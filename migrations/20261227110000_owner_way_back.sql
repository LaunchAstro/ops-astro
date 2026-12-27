-- SPDX-License-Identifier: AGPL-3.0-only
-- A UTC timestamp ID (docs/local/DATA.md, "What the schema is").
--
-- 20261227110000 the way back for ONE named owner who has lost their
-- authenticator (#4075). An ordinary reset (20261005235557) is one member's
-- act on another, so an owner with nobody above them has none. Here a login
-- that can do nothing else asks, and the endings worker carries it out
-- (`packages/core-commands/src/commands/owner-recovery.ts`).
--
--   * `ops.owner_recovery` names the one owner, written at set-up through the
--     administrator's connection. No function takes a name.
--   * `ops.owner_recovery_requests` holds each request with the factor that
--     stood. A row is never changed: what became of it is read from the reset
--     row that carries its number (`factor_resets.recovery_request_id`).
--   * `ops.owner_recovery_state()` says whether one may be asked for, what
--     became of the last, and whether a mail will tell the owner; `ops.ask_owner_recovery()` writes one.
--
-- A request dies after ten minutes by the database's clock. One carried out
-- closes the way for 24 hours; one that lapsed closes nothing.
--
-- Who may do what. `ops_astro_owner_recovery`, a role no one logs in as, runs
-- the two functions and holds nothing else. PUBLIC and the application's
-- group hold nothing on the tables or the functions, so a fault in the API can
-- neither name an owner nor ask. The worker reads requests on the
-- administrator's connection, and acts on the application's inside the business.

do $$ begin
  create role ops_astro_owner_recovery nologin nosuperuser nocreatedb nocreaterole noreplication nobypassrls;
exception when duplicate_object or unique_violation then null;
end $$;

do $$ begin
  if exists (select 1 from pg_roles where rolname = 'ops_astro_owner_recovery' and (rolcanlogin
      or rolsuper or rolcreatedb or rolcreaterole or rolreplication or rolbypassrls)) then
    alter role ops_astro_owner_recovery nologin nosuperuser nocreatedb nocreaterole noreplication nobypassrls;
  end if;
end $$;

create table ops.owner_recovery (
  singleton   boolean     not null default true primary key check (singleton),
  business_id uuid        not null,
  person_id   uuid        not null,
  login_id    uuid        not null,
  named_at    timestamptz not null default clock_timestamp(),
  foreign key (business_id, person_id) references public.people (business_id, id),
  foreign key (business_id, login_id) references public.logins (business_id, id)
);

create table ops.owner_recovery_requests (
  id          uuid        not null default gen_random_uuid() primary key,
  business_id uuid        not null,
  person_id   uuid        not null,
  login_id    uuid        not null,
  factor_id   uuid        not null,
  asked_at    timestamptz not null default clock_timestamp(),
  foreign key (business_id, person_id) references public.people (business_id, id),
  foreign key (business_id, login_id) references public.logins (business_id, id)
);

-- Row security forced and no policy: no row for anybody but a role that may
-- bypass it, as the administrator's connection and the two functions' owner do.
alter table ops.owner_recovery enable row level security;
alter table ops.owner_recovery force row level security;
alter table ops.owner_recovery_requests enable row level security;
alter table ops.owner_recovery_requests force row level security;
revoke all on ops.owner_recovery, ops.owner_recovery_requests from public, ops_astro_app;

create function ops.owner_recovery_request_stands() returns trigger
  language plpgsql set search_path = pg_catalog as $$
begin
  raise exception 'a recovery request is never changed' using errcode = '55000';
end $$;
revoke all on function ops.owner_recovery_request_stands() from public;

create trigger owner_recovery_requests_stand
  before update or delete on ops.owner_recovery_requests
  for each row execute function ops.owner_recovery_request_stands();

-- The request a reset carried out; null for every ordinary reset. Unique, so
-- two workers carry one request out once.
alter table public.factor_resets
  add column recovery_request_id uuid unique references ops.owner_recovery_requests (id);

-- Whether a request may be made, what became of the named owner's last one, and
-- whether a mail will tell them: `on`, `off` with delivery to staff not live or
-- no worker to send as, `no-address` with none confirmed and in use. `refusal`
-- is null when one may. It runs as its definer with row security off, as
-- `factor_login_live_elsewhere` does: its own tables and `factor_resets` force
-- row security, and with no business set their rows would look absent, so a
-- reset that was done would read as lapsed. An owner that may not see past it is refused.
create function ops.owner_recovery_state()
  returns table (refusal text, last text, asked_at timestamptz, mail text)
  language sql stable security definer
  set search_path = pg_catalog, public
  set row_security = off
as $$
  with named as (
    select o.business_id, o.person_id, o.login_id, l.provider, l.subject,
           encode(sha256(convert_to(l.subject, 'UTF8')), 'hex') as digest
      from ops.owner_recovery o
      join public.logins l on l.business_id = o.business_id and l.id = o.login_id
  ), latest as (
    select r.asked_at, r.asked_at > clock_timestamp() - interval '10 minutes' as fresh,
           f.id as reset, f.done_at
      from ops.owner_recovery_requests r
      join named n on n.business_id = r.business_id and n.person_id = r.person_id
       and n.login_id = r.login_id
      left join public.factor_resets f on f.recovery_request_id = r.id
     order by r.asked_at desc, r.id limit 1
  ), judged as (
    select
      (select case when latest.reset is not null and latest.done_at is not null then 'done'
                   when latest.reset is not null then 'recorded'
                   when latest.fresh then 'asked'
                   else 'lapsed' end from latest) as last,
      (select latest.asked_at from latest) as asked_at,
      exists (select 1 from named) as is_named,
      exists (select 1 from named n
                join public.memberships m on m.business_id = n.business_id
                 and m.person_id = n.person_id and m.active and m.role_key = 'owner'
                join public.person_logins pl on pl.business_id = n.business_id
                 and pl.person_id = n.person_id and pl.login_id = n.login_id and pl.active
                join public.actors a on a.business_id = n.business_id
                 and a.person_id = n.person_id and a.kind = 'person' and a.active
               where n.provider = 'supabase'
                 and not exists (select 1 from public.access_endings e
                   where e.business_id = n.business_id and e.login_id = n.login_id)) as stands,
      exists (select 1 from named n
                join public.second_factors f on f.business_id = n.business_id
                 and f.person_id = n.person_id and f.subject_digest = n.digest
               where f.status = 'verified') as enrolled,
      exists (select 1 from named n
                join public.logins l on l.provider = n.provider and l.subject = n.subject
                 and l.business_id <> n.business_id
                join public.person_logins pl on pl.business_id = l.business_id
                 and pl.login_id = l.id and pl.active
               where not exists (select 1 from public.access_endings e
                 where e.business_id = l.business_id and e.login_id = l.id)) as elsewhere,
      exists (select 1 from public.factor_resets f
               where f.recovery_request_id is not null
                 and f.reset_at > clock_timestamp() - interval '24 hours') as lately,
      exists (select 1 from named n
                join public.person_identifiers p on p.business_id = n.business_id
                 and p.person_id = n.person_id and p.kind = 'email'
                 and p.review_state = 'confirmed' and p.retired_at is null) as reachable,
      exists (select 1 from named n
                join public.actors w on w.business_id = n.business_id
                 and w.kind = 'worker' and w.active
                join ops.mail_control c on c.mode = 'live'
                 and 'staff' = any(c.release_classes)) as delivers
  )
  select case when not is_named then 'not-named'
              when last = 'recorded' then 'provider-step-owed'
              when lately then 'recovered-lately'
              when last = 'asked' then 'already-asked'
              when not stands then 'not-an-active-owner'
              when elsewhere then 'login-in-a-second-business'
              when not enrolled then 'no-second-step'
         end, coalesce(last, 'none'), asked_at,
         case when not reachable then 'no-address' when not delivers then 'off' else 'on' end
    from judged
$$;
revoke all on function ops.owner_recovery_state() from public;

-- One request, or the reason there is none. Its lock comes before it looks,
-- so of two at once the second sees the first.
create function ops.ask_owner_recovery() returns text
  language plpgsql volatile security definer
  set search_path = pg_catalog, public
  set row_security = off
as $$
declare
  why text;
begin
  perform pg_advisory_xact_lock(hashtextextended('owner-recovery-request', 0));
  select s.refusal into why from ops.owner_recovery_state() s;
  if why is not null then return why; end if;
  insert into ops.owner_recovery_requests (business_id, person_id, login_id, factor_id)
  select o.business_id, o.person_id, o.login_id, f.id
    from ops.owner_recovery o
    join public.logins l on l.business_id = o.business_id and l.id = o.login_id
    join public.second_factors f on f.business_id = o.business_id and f.person_id = o.person_id
     and f.subject_digest = encode(sha256(convert_to(l.subject, 'UTF8')), 'hex')
   where f.status = 'verified';
  if not found then return 'no-second-step'; end if;
  return 'asked';
end $$;
revoke all on function ops.ask_owner_recovery() from public;

grant usage on schema ops to ops_astro_owner_recovery;
grant execute on function ops.owner_recovery_state(), ops.ask_owner_recovery()
  to ops_astro_owner_recovery;

comment on role ops_astro_owner_recovery is
  'The way back for one named owner. Runs ops.owner_recovery_state() and '
  'ops.ask_owner_recovery(); no read, no other write, no login of its own.';

-- The mail that tells the owner, in the existing outbox: `source_id` their
-- login, `token_id` (and so the job's own id) the reset, so it is made once.
alter table ops.mail_jobs drop constraint mail_jobs_kind_check;
alter table ops.mail_jobs add constraint mail_jobs_kind_check
  check (kind in ('invitation', 'password', 'reset', 'recovery', 'inbox', 'owner_test'));
alter table ops.mail_jobs drop constraint mail_job_shape;
alter table ops.mail_jobs add constraint mail_job_shape check (
  (kind in ('invitation', 'password', 'reset', 'recovery') and source_id is not null and token_id is not null and cardinality(item_ids) = 0)
  or (kind = 'inbox' and source_id is null and token_id is null and cardinality(item_ids) between 1 and 100)
  or (kind = 'owner_test' and source_id is null and token_id is null and cardinality(item_ids) = 0 and recipient_class = 'owner_test'));
