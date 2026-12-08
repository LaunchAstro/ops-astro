-- SPDX-License-Identifier: AGPL-3.0-only
-- A UTC timestamp ID (docs/local/DATA.md, "What the schema is").
--
-- 20261208230000 sign-in finds the login's one business (#1999 PR 1, #2717).
--
-- The sign-in page will ask for an email and a password only, so the server
-- must find the business a verified subject's login belongs to. That read
-- crosses tenants, which row security forbids the application, so it is one
-- narrow definer function behind a role of its own, as the business lookup
-- (0046) is. A second definer answers, for the commands that make logins
-- (#2718), whether an address already belongs to another business.
--
--   * `ops.sign_in_businesses(provider, subject)`: one array of the distinct business ids
--     where that subject holds a login row, any mapping state, and nothing
--     else: no key, name, person, login or membership. No limit, because the
--     whole set is what tells one business from two (a data error the server
--     refuses). It judges nothing: the one business it names is tested by
--     `standingOf`, as the application, in that business. Only
--     `ops_astro_sign_in` may run it; the API takes that role by name in one
--     transaction (`set local role`), on its own hosted login
--     (`DATABASE_SIGN_IN_URL`) or the owner's connection locally.
--   * `public.login_address_held_elsewhere(address)`: whether any business
--     but the caller's (`app_business_id()`, so a caller cannot name another)
--     holds the address as a live pending invitation or as a confirmed email
--     of a person with an active login. One boolean; no business set answers
--     true, which refuses. The application group may run it.
--
-- Both are owned by `ops_astro_sign_in_owner`: NOLOGIN, BYPASSRLS, `select`
-- on exactly the columns they read, no write, no member, no membership. Each
-- runs with `row_security = off`, so an owner that did not bypass row
-- security would fail closed rather than answer from one business's rows,
-- and with `search_path = pg_catalog, pg_temp` over fully qualified names,
-- so no table of the caller's making stands in for one of these.
--
-- The caller, `ops_astro_sign_in`, is NOLOGIN and holds three things: execute
-- on the sign-in function, and `insert` and `select` on the one column of
-- `ops.ended_provider_sessions` that ending a provider session writes (0061),
-- for a half-made sign-in the server ends. The lookup role is not widened.
-- Roles, grants and functions only: no row changes.

-- Both roles are the cluster's, shared by every database on it: made with
-- every attribute said out loud, altered only when one made earlier differs.
do $$ begin
  create role ops_astro_sign_in_owner nologin nosuperuser nocreatedb nocreaterole noreplication
    bypassrls;
exception when duplicate_object or unique_violation then null;
end $$;

do $$ begin
  create role ops_astro_sign_in nologin nosuperuser nocreatedb nocreaterole noreplication
    nobypassrls;
exception when duplicate_object or unique_violation then null;
end $$;

do $$ begin
  if exists (select 1 from pg_catalog.pg_roles where rolname = 'ops_astro_sign_in_owner'
      and (rolcanlogin or rolsuper or rolcreatedb or rolcreaterole or rolreplication
           or not rolbypassrls)) then
    alter role ops_astro_sign_in_owner nologin nosuperuser nocreatedb nocreaterole noreplication
      bypassrls;
  end if;
  if exists (select 1 from pg_catalog.pg_roles where rolname = 'ops_astro_sign_in'
      and (rolcanlogin or rolsuper or rolcreatedb or rolcreaterole or rolreplication
           or rolbypassrls)) then
    alter role ops_astro_sign_in nologin nosuperuser nocreatedb nocreaterole noreplication
      nobypassrls;
  end if;
end $$;

-- Neither holds another role, whoever granted it (as 20261004102910 for the
-- backup and lookup identities), and the run stops if one is left.
do $$
declare
  held record;
begin
  for held in
    select g.rolname as granted, r.rolname as member, b.rolname as grantor
      from pg_catalog.pg_auth_members m
      join pg_catalog.pg_roles g on g.oid = m.roleid
      join pg_catalog.pg_roles r on r.oid = m.member
      join pg_catalog.pg_roles b on b.oid = m.grantor
     where r.rolname in ('ops_astro_sign_in_owner', 'ops_astro_sign_in')
  loop
    execute pg_catalog.format('revoke %I from %I granted by %I', held.granted, held.member,
                              held.grantor);
  end loop;
  if exists (select from pg_catalog.pg_auth_members
              where member in ('ops_astro_sign_in_owner'::pg_catalog.regrole,
                               'ops_astro_sign_in'::pg_catalog.regrole)) then
    raise exception 'ops_astro_sign_in_owner or ops_astro_sign_in still holds another role'
      using errcode = 'insufficient_privilege';
  end if;
end $$;

-- No API role is a member of either, directly or through a role between, as
-- 20261208150000 asks of an owner: a member takes what is granted below, and
-- `anon` would run the read across businesses. The run stops rather than
-- revoke, so a database's own sign-in login keeps its membership. A cluster
-- with no API role has nothing to find.
do $$
declare
  found text;
begin
  select pg_catalog.format('%s is a member of %s', a.rolname, i.rolname) into found
    from pg_catalog.pg_roles a
    cross join pg_catalog.pg_roles i
   where a.rolname in ('anon', 'authenticated', 'service_role')
     and i.rolname in ('ops_astro_sign_in_owner', 'ops_astro_sign_in')
     and pg_catalog.pg_has_role(a.oid, i.oid, 'member')
   order by a.rolname, i.rolname
   limit 1;
  if found is not null then
    raise exception 'an API role is a member of a sign-in identity: %', found
      using errcode = 'insufficient_privilege';
  end if;
end $$;

-- Nothing but what is granted below, whatever a role made earlier held.
revoke all on all tables in schema public from ops_astro_sign_in_owner, ops_astro_sign_in;
revoke all on all tables in schema ops from ops_astro_sign_in_owner, ops_astro_sign_in;
revoke all on all functions in schema public from ops_astro_sign_in_owner, ops_astro_sign_in;
revoke all on all functions in schema ops from ops_astro_sign_in_owner, ops_astro_sign_in;

grant usage on schema public, ops to ops_astro_sign_in_owner;
grant select (business_id, provider, subject) on public.logins to ops_astro_sign_in_owner;
grant select (business_id, address, state, expires_at) on public.invitations
  to ops_astro_sign_in_owner;
grant select (business_id, person_id, kind, value, review_state) on public.person_identifiers
  to ops_astro_sign_in_owner;
grant select (business_id, person_id, active) on public.person_logins to ops_astro_sign_in_owner;
grant execute on function public.app_business_id() to ops_astro_sign_in_owner;

grant usage on schema ops to ops_astro_sign_in;
grant select (session_id), insert (session_id) on ops.ended_provider_sessions to ops_astro_sign_in;

create function ops.sign_in_businesses(provider text, subject text)
  returns uuid[]
  language sql
  stable
  security definer
  set search_path = pg_catalog, pg_temp
  set row_security = off
as $$
  select coalesce(array_agg(distinct l.business_id order by l.business_id), '{}')
    from public.logins l
   where l.provider = sign_in_businesses.provider
     and l.subject = sign_in_businesses.subject
$$;

create function public.login_address_held_elsewhere(address text)
  returns boolean
  language sql
  stable
  security definer
  set search_path = pg_catalog, pg_temp
  set row_security = off
as $$
  select public.app_business_id() is null
      or exists (
           select 1 from public.invitations i
            where i.address = pg_catalog.lower(pg_catalog.btrim(login_address_held_elsewhere.address))
              and i.state = 'pending' and i.expires_at > pg_catalog.now()
              and i.business_id <> public.app_business_id())
      or exists (
           select 1
             from public.person_identifiers p
             join public.person_logins pl
               on pl.business_id = p.business_id and pl.person_id = p.person_id and pl.active
            where p.kind = 'email' and p.review_state = 'confirmed'
              and pg_catalog.lower(pg_catalog.btrim(p.value))
                  = pg_catalog.lower(pg_catalog.btrim(login_address_held_elsewhere.address))
              and p.business_id <> public.app_business_id())
$$;

-- Every grant and revoke on the two is made while the migrator owns them: a
-- migrating login that is no superuser (hosted, 20261005063514) may not make
-- one after the owner takes them, and Postgres only warns. The ownership
-- change below carries each grant over to the new owner.
revoke all on function ops.sign_in_businesses(text, text) from public;
revoke all on function public.login_address_held_elsewhere(text) from public;
grant execute on function ops.sign_in_businesses(text, text) to ops_astro_sign_in;
grant execute on function public.login_address_held_elsewhere(text) to ops_astro_app;

-- A hosted project grants its API roles execute on every new function by
-- default (#2657): revoked here by name where those roles exist.
do $$
begin
  if exists (select 1 from pg_catalog.pg_roles where rolname = 'anon') then
    revoke all on function ops.sign_in_businesses(text, text) from anon;
    revoke all on function public.login_address_held_elsewhere(text) from anon;
  end if;
  if exists (select 1 from pg_catalog.pg_roles where rolname = 'authenticated') then
    revoke all on function ops.sign_in_businesses(text, text) from authenticated;
    revoke all on function public.login_address_held_elsewhere(text) from authenticated;
  end if;
  if exists (select 1 from pg_catalog.pg_roles where rolname = 'service_role') then
    revoke all on function ops.sign_in_businesses(text, text) from service_role;
    revoke all on function public.login_address_held_elsewhere(text) from service_role;
  end if;
end $$;

-- The owner takes them. A superuser may hand a function to any role; a
-- migrating login that is not one needs to be able to act as the new owner
-- and the owner needs CREATE on each schema for the change, so both are held
-- for these statements only and taken back after.
do $$
declare
  migrator pg_catalog.text := current_user;
  superuser boolean := (select rolsuper from pg_catalog.pg_roles where rolname = current_user);
begin
  if not superuser then
    execute pg_catalog.format('grant ops_astro_sign_in_owner to %I with set true, inherit false',
                              migrator);
  end if;
  grant create on schema public, ops to ops_astro_sign_in_owner;
  alter function ops.sign_in_businesses(text, text) owner to ops_astro_sign_in_owner;
  alter function public.login_address_held_elsewhere(text) owner to ops_astro_sign_in_owner;
  revoke create on schema public, ops from ops_astro_sign_in_owner;
  if not superuser then
    execute pg_catalog.format('revoke ops_astro_sign_in_owner from %I granted by %I', migrator,
                              migrator);
  end if;
end $$;

-- The migrating login may take the caller role by name and holds none of its
-- privileges otherwise, as 20261005063514 lets it take the lookup role: only
-- where it holds ADMIN OPTION directly and may not yet take the role.
do $$
begin
  if exists (select from pg_catalog.pg_auth_members
              where roleid = 'ops_astro_sign_in'::pg_catalog.regrole
                and member = (select oid from pg_catalog.pg_roles where rolname = current_user)
                and admin_option)
     and not pg_catalog.pg_has_role(current_user, 'ops_astro_sign_in', 'SET') then
    execute pg_catalog.format('grant ops_astro_sign_in to %I with inherit false, set true',
                              current_user);
  end if;
end $$;

comment on role ops_astro_sign_in_owner is
  'Owns the sign-in lookup and the link-time address check. Reads the columns they need '
  'past row security; no write, no login, no member.';
comment on role ops_astro_sign_in is
  'Sign-in lookup identity. Runs ops.sign_in_businesses and ends a provider session; '
  'nothing else, no login of its own.';
