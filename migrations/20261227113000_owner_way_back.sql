-- SPDX-License-Identifier: AGPL-3.0-only
-- A UTC timestamp ID (docs/local/DATA.md, "What the schema is").
--
-- 20261227113000 the way back for ONE named owner who has lost their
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
-- neither name an owner nor ask. The worker reads requests and keeps its word
-- by four functions of a role of its own, and acts on the application's login
-- inside the business. The administrator's connection is for the set-up alone.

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
--
-- Beside it the id of the key its audit event is sealed under (not a secret;
-- `owner-reset-key.ts`), so the event can be checked after a change of the main key.
-- Both or neither, and neither changes once the row stands: the application may
-- update this table, and a changed one would part the reset from its event.
alter table public.factor_resets
  add column recovery_request_id uuid unique references ops.owner_recovery_requests (id),
  add column recovery_audit_key_id text,
  add constraint factor_resets_recovery_sealed check (
    (recovery_request_id is null) = (recovery_audit_key_id is null)
    and (recovery_audit_key_id is null or recovery_audit_key_id ~ '^[A-Za-z0-9._@/-]{1,64}$'));

create function ops.factor_reset_recovery_stands() returns trigger
  language plpgsql set search_path = pg_catalog as $$
begin
  if new.recovery_request_id is distinct from old.recovery_request_id
     or new.recovery_audit_key_id is distinct from old.recovery_audit_key_id then
    raise exception 'the request and key of a reset are never changed' using errcode = '55000';
  end if;
  return new;
end $$;
revoke all on function ops.factor_reset_recovery_stands() from public;

create trigger factor_resets_recovery_stands
  before update on public.factor_resets
  for each row execute function ops.factor_reset_recovery_stands();

-- What the endings worker says of itself at each pass, by this database's
-- clock: that it holds the key that was placed and has just sealed with it, or
-- why not, in one of a few fixed words. `failed` is a request it tried and
-- could not carry out; it stays until one is, or the key is placed or the
-- owner named anew. `ready_since` begins again after any gap.
create table ops.owner_recovery_worker (
  singleton      boolean     not null default true primary key check (singleton),
  audit_key_id   text,
  audit_key_mark text        check (audit_key_mark ~ '^[0-9a-f]{64}$'),
  said           text        check (said in ('ready', 'no-audit-key', 'malformed-audit-key',
                               'keyring-present', 'wrong-audit-key', 'owner-changed',
                               'helper-silent', 'database', 'other')),
  said_at        timestamptz,
  said_key_id    text,
  ready_since    timestamptz,
  business_id    uuid,
  person_id      uuid,
  login_id       uuid,
  failed         text        check (failed in ('database', 'other')),
  constraint owner_recovery_worker_key check ((audit_key_id is null) = (audit_key_mark is null)),
  constraint owner_recovery_worker_said check ((said is null) = (said_at is null))
);
alter table ops.owner_recovery_worker enable row level security;
alter table ops.owner_recovery_worker force row level security;
revoke all on ops.owner_recovery_worker from public, ops_astro_app;

-- Whether a request may be made, what became of the named owner's last one, and
-- whether a mail will tell them: `on`, `off` with delivery to staff not live or
-- no worker to send as, `stalled` with no pass of the mail worker in the last five
-- minutes, `no-address` with none confirmed and in use. `worker` is whether the
-- endings worker could carry a reset out, from its own word: `ready`, that word,
-- `silent` with none in the last five minutes, `act-failed` after a try that failed,
-- `lapsed` when the last request ran out and it has not come back since. It
-- refuses nothing: the owner may ask all the same. `refusal`
-- is null when one may. It runs as its definer with row security off, as
-- `factor_login_live_elsewhere` does: its own tables and `factor_resets` force
-- row security, and with no business set their rows would look absent, so a
-- reset that was done would read as lapsed. An owner that may not see past it is refused.
create function ops.owner_recovery_state()
  returns table (refusal text, last text, asked_at timestamptz, mail text, worker text)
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
                 and 'staff' = any(c.release_classes)) as delivers,
      -- Each pass of the mail worker sets the next one a minute on.
      exists (select 1 from ops.mail_control c
               where c.next_pass_at > clock_timestamp() - interval '5 minutes') as passing
  ), spoken as (
    select case
        when w.said is null or w.said_at not between clock_timestamp() - interval '5 minutes'
                                                 and clock_timestamp() then 'silent'
        -- Said of an owner named before this one, or under a key replaced since.
        when (w.business_id, w.person_id, w.login_id)
             is distinct from (n.business_id, n.person_id, n.login_id) then 'silent'
        when w.said not in ('ready', 'helper-silent') then w.said
        when w.said_key_id is distinct from w.audit_key_id then 'silent'
        -- Before a failed act: a reset asked for now would be done by half, which the owner must read.
        when w.said <> 'ready' then w.said
        when w.failed is not null then 'act-failed'
        when j.last = 'lapsed' and w.ready_since <= j.asked_at + interval '10 minutes'
          then 'lapsed'
        else 'ready' end as word
      from named n cross join ops.owner_recovery_worker w cross join judged j
  )
  select case when not is_named then 'not-named'
              when last = 'recorded' then 'provider-step-owed'
              when lately then 'recovered-lately'
              when last = 'asked' then 'already-asked'
              when not stands then 'not-an-active-owner'
              when elsewhere then 'login-in-a-second-business'
              when not enrolled then 'no-second-step'
         end, coalesce(last, 'none'), asked_at,
         case when not reachable then 'no-address' when not delivers then 'off'
              when not passing then 'stalled' else 'on' end,
         coalesce((select word from spoken), 'silent')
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

-- The endings worker's own way to the three tables above: four functions and a
-- role that runs those and nothing else. They answer whom the installation
-- names and the requests that stand, and keep the worker's own word and a try
-- that failed. None of them takes a name, writes a request or a reset, or can
-- touch the key's id or its mark. Its login takes the role by name.
do $$ begin
  create role ops_astro_way_back_worker nologin nosuperuser nocreatedb nocreaterole noreplication nobypassrls;
exception when duplicate_object or unique_violation then null;
end $$;

do $$ begin
  if exists (select 1 from pg_roles where rolname = 'ops_astro_way_back_worker' and (rolcanlogin
      or rolsuper or rolcreatedb or rolcreaterole or rolreplication or rolbypassrls)) then
    alter role ops_astro_way_back_worker nologin nosuperuser nocreatedb nocreaterole noreplication nobypassrls;
  end if;
end $$;

-- The owner named now, with the id and mark of the key that was placed; both
-- null before one is. No row when nobody is named.
create function ops.way_back_named()
  returns table (business_id uuid, person_id uuid, login_id uuid, audit_key_id text, audit_key_mark text)
  language sql stable security definer
  set search_path = pg_catalog, public
  set row_security = off
as $$
  select n.business_id, n.person_id, n.login_id, w.audit_key_id, w.audit_key_mark
    from ops.owner_recovery n
    left join ops.owner_recovery_worker w on true
$$;

-- Requests of the last ten minutes not carried out, of the owner named now and
-- no other, oldest first. The time is text, so none of it is lost on the way back.
create function ops.way_back_requests()
  returns table (id uuid, business_id uuid, person_id uuid, login_id uuid, factor_id uuid, asked_at text)
  language sql stable security definer
  set search_path = pg_catalog, public
  set row_security = off
as $$
  select r.id, r.business_id, r.person_id, r.login_id, r.factor_id, r.asked_at::text
    from ops.owner_recovery_requests r
    join ops.owner_recovery n on n.business_id = r.business_id
     and n.person_id = r.person_id and n.login_id = r.login_id
   where r.asked_at > clock_timestamp() - interval '10 minutes'
     and not exists (select 1 from public.factor_resets f where f.recovery_request_id = r.id)
   order by r.asked_at, r.id
$$;

-- This pass's word, under the key it holds. It is kept only while `login` is
-- the one named now: false, and nothing written, for any other, and for a key
-- id of another form. A word outside the table's list is refused there.
-- `ready_since` goes on only from a `ready` of the last five minutes, for the
-- same login under the same key.
create function ops.way_back_say(login uuid, word text, key_id text) returns boolean
  language sql volatile security definer
  set search_path = pg_catalog, public
  set row_security = off
as $$
  with told as (
    insert into ops.owner_recovery_worker as w
      (said, said_at, said_key_id, ready_since, business_id, person_id, login_id)
    select way_back_say.word, clock_timestamp(), way_back_say.key_id,
           case when way_back_say.word = 'ready' then clock_timestamp() end,
           n.business_id, n.person_id, n.login_id
      from ops.owner_recovery n
     where n.login_id = way_back_say.login
       and (way_back_say.key_id is null or way_back_say.key_id ~ '^[A-Za-z0-9._@/-]{1,64}$')
    on conflict (singleton) do update set
      said = excluded.said, said_at = excluded.said_at, said_key_id = excluded.said_key_id,
      business_id = excluded.business_id, person_id = excluded.person_id,
      login_id = excluded.login_id,
      ready_since = case
        when excluded.said = 'ready' and w.said = 'ready'
         and w.said_key_id is not distinct from excluded.said_key_id
         and w.login_id is not distinct from excluded.login_id
         and w.said_at > clock_timestamp() - interval '5 minutes' then w.ready_since
        else excluded.ready_since end
    returning 1
  )
  select exists (select 1 from told)
$$;

-- A request it tried and could not carry out; null once one is. Nothing before the first word.
create function ops.way_back_failed(fault text) returns void
  language sql volatile security definer
  set search_path = pg_catalog, public
  set row_security = off
as $$
  update ops.owner_recovery_worker set failed = way_back_failed.fault
$$;

revoke all on function ops.way_back_named(), ops.way_back_requests(),
  ops.way_back_say(uuid, text, text), ops.way_back_failed(text) from public;

grant usage on schema ops to ops_astro_way_back_worker;
grant execute on function ops.way_back_named(), ops.way_back_requests(),
  ops.way_back_say(uuid, text, text), ops.way_back_failed(text) to ops_astro_way_back_worker;

comment on role ops_astro_way_back_worker is
  'The endings worker''s part in the way back for one named owner. Runs ops.way_back_named(), '
  'ops.way_back_requests(), ops.way_back_say() and ops.way_back_failed(); no read, no other '
  'write, no login of its own.';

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
