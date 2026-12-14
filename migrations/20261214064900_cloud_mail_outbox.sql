-- SPDX-License-Identifier: AGPL-3.0-only
-- The cloud mail worker's durable retries. No schedule or send is enabled by this migration.

do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'ops_astro_mail') then
    create role ops_astro_mail nologin nosuperuser nocreatedb nocreaterole noreplication nobypassrls;
  elsif exists (select 1 from pg_roles where rolname = 'ops_astro_mail'
      and (rolcanlogin or rolsuper or rolcreatedb or rolcreaterole or rolreplication or rolbypassrls)) then
    raise exception 'Existing mail role has unexpected authority';
  end if;
end $$;
-- The same application authority the existing mail worker uses, plus its private delivery ledger.
-- The API is not a member of this role and cannot read retained encrypted links or open the gate.
grant ops_astro_app to ops_astro_mail;
grant usage on schema ops to ops_astro_mail;

create table ops.mail_control (
  singleton boolean primary key default true check (singleton),
  mode text not null default 'off' check (mode in ('off', 'owner_test', 'live')),
  release_classes text[] not null default '{}' check (release_classes <@ array['staff', 'client']::text[]),
  owner_test_job uuid,
  owner_test_address_digest text check (owner_test_address_digest ~ '^[0-9a-f]{64}$'),
  release_evidence text,
  lease_id uuid,
  lease_until timestamptz,
  next_pass_at timestamptz not null default now(),
  cursor_business uuid,
  day_start date not null default current_date,
  day_reserved integer not null default 0 check (day_reserved >= 0),
  daily_limit integer not null default 20 check (daily_limit between 1 and 100),
  constraint mail_test_has_one_intent check (mode <> 'owner_test' or
    (owner_test_job is not null and owner_test_address_digest is not null)),
  constraint mail_live_has_release check (mode <> 'live' or
    (cardinality(release_classes) > 0 and release_evidence is not null))
);
insert into ops.mail_control (singleton) values (true);
revoke all on ops.mail_control from public, ops_astro_app;
grant select on ops.mail_control to ops_astro_mail;
grant update (lease_id, lease_until, next_pass_at, cursor_business, day_start, day_reserved)
  on ops.mail_control to ops_astro_mail;

create table ops.mail_jobs (
  business_id uuid not null,
  id uuid not null,
  kind text not null check (kind in ('invitation', 'password', 'inbox', 'owner_test')),
  source_id uuid,
  token_id uuid,
  item_ids uuid[] not null default '{}',
  worker_actor_id uuid not null,
  recipient_class text not null check (recipient_class in ('staff', 'client', 'owner_test')),
  address_digest text not null check (address_digest ~ '^[0-9a-f]{64}$'),
  payload_digest text not null check (payload_digest ~ '^[0-9a-f]{64}$'),
  ciphertext text,
  state text not null default 'pending'
    check (state in ('pending', 'dispatching', 'accepted', 'delivered', 'bounced', 'cancelled', 'held')),
  attempts integer not null default 0 check (attempts >= 0),
  generation integer not null default 0 check (generation >= 0),
  next_at timestamptz not null default now(),
  first_possible_at timestamptz,
  uncertain_since timestamptz,
  expires_at timestamptz not null,
  message_id text check (message_id ~ '^[A-Za-z0-9-]{1,64}$'),
  needs_attention boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (business_id, id),
  unique (id),
  foreign key (business_id, business_id) references public.businesses (business_id, id),
  foreign key (business_id, worker_actor_id) references public.actors (business_id, id),
  constraint mail_job_shape check (
    (kind in ('invitation', 'password') and source_id is not null and token_id is not null and cardinality(item_ids) = 0)
    or (kind = 'inbox' and source_id is null and token_id is null and cardinality(item_ids) between 1 and 100)
    or (kind = 'owner_test' and source_id is null and token_id is null and cardinality(item_ids) = 0 and recipient_class = 'owner_test')),
  constraint mail_job_payload_retention check (
    (state in ('pending', 'dispatching') and ciphertext is not null and length(ciphertext) between 38 and 22000)
    or (state not in ('pending', 'dispatching') and ciphertext is null))
);
create unique index mail_jobs_token on ops.mail_jobs (business_id, token_id) where token_id is not null;
create unique index mail_jobs_message on ops.mail_jobs (message_id) where message_id is not null;
create index mail_jobs_due on ops.mail_jobs (business_id, next_at, id)
  where state in ('pending', 'dispatching');
alter table ops.mail_jobs enable row level security;
alter table ops.mail_jobs force row level security;
create policy tenancy_mail_jobs on ops.mail_jobs as restrictive for all
  using (business_id = (select public.app_business_id()))
  with check (business_id = (select public.app_business_id()));
create policy authority_mail_jobs on ops.mail_jobs as permissive for all
  to ops_astro_mail using (true) with check (true);
revoke all on ops.mail_jobs from public, ops_astro_app;
grant select, insert, update on ops.mail_jobs to ops_astro_mail;

-- Only closes owner_test. Neither this trigger nor the worker can open live mode or replenish
-- the one owner intent. The private job stays as a permanent record after its payload is erased.
create function ops.close_mail_owner_test() returns trigger
language plpgsql security definer set search_path = pg_catalog, ops as $$
begin
  if new.kind = 'owner_test' and old.state in ('pending', 'dispatching')
      and new.state not in ('pending', 'dispatching') then
    update ops.mail_control set mode = 'off'
      where singleton and mode = 'owner_test' and owner_test_job = new.id;
  end if;
  return new;
end $$;
revoke all on function ops.close_mail_owner_test() from public;
create trigger close_mail_owner_test after update on ops.mail_jobs
  for each row execute function ops.close_mail_owner_test();

-- A verified webhook can precede the sender's commit. Keep only its three non-content facts.
create table ops.mail_events (
  event_digest text primary key check (event_digest ~ '^[0-9a-f]{64}$'),
  message_id text not null check (message_id ~ '^[A-Za-z0-9-]{1,64}$'),
  kind text not null check (kind in ('email.delivered', 'email.bounced')),
  received_at timestamptz not null default clock_timestamp()
);
create index mail_events_message on ops.mail_events (message_id);
revoke all on ops.mail_events from public, ops_astro_app;
grant select, insert, delete on ops.mail_events to ops_astro_mail;

comment on table ops.mail_jobs is
  'Tenant-scoped private mail ledger. AES-256-GCM payloads retained only while retryable; no plaintext token. Not exposed through the Data API.';
comment on table ops.mail_control is
  'Operator release and global pass lease. Runtime may advance its lease and counters, never open mail or replace the one owner test.';
