-- SPDX-License-Identifier: AGPL-3.0-only
--
-- #2660: a hosted project's API roles hold nothing in `public`.
--
-- A hosted Supabase project grants `anon`, `authenticated` and `service_role`
-- all privileges on every new table and sequence in `public` and execute on
-- every new function, by default. Nothing here reaches `public` through those
-- roles: the application uses its own roles, and Realtime reads only
-- `realtime.messages`, whose receive policies call the two checks below as
-- `authenticated`. Forced row security kept their reads empty, but TRUNCATE
-- ignores it. So every table, sequence and routine privilege in `public` is
-- revoked from the three roles, each named in its own statements; the
-- defaults that grant them are withdrawn for the migrating role (and for the
-- platform's own role where the migrating role may); and the two receive
-- checks are granted back to `authenticated` where Realtime is installed.
--
-- Plain Postgres and the self-hosted server have none of these roles, and the
-- block does nothing there. The migration fails if an API role may still reach
-- a `public` table, view, foreign table, sequence, column, function or
-- procedure afterwards, but through the two checks: named on it, itself or
-- through any role it is a member of; through a grant to PUBLIC on a relation
-- or column; as a member of the object's owner; or as a member of a superuser
-- or of a predefined role that reads, writes or maintains every table.
--
-- It is named to run after every migration on main when it was written, so
-- its revokes and its check see their objects. An object a later migration
-- makes gets nothing for the API roles from the migrating role's defaults, and
-- `tests/tenancy/hosted-api-role-grants.test.ts` asks every object on a
-- hosted-shaped database.
--
-- The check reads grants to the three roles and to every role they are members
-- of, whether the membership is inherited or SET only. The execute Postgres
-- gives `public` on every new function is each definer's own migration's to
-- revoke (`tests/tenancy/hosted-definer-grants.test.ts` holds that). The
-- defaults are withdrawn for the role running this migration (and the
-- platform's where it may); an object another role makes in `public` later
-- keeps that role's own.

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on all tables in schema public from anon;
    revoke all on all sequences in schema public from anon;
    revoke all on all routines in schema public from anon;
    alter default privileges in schema public revoke all on tables from anon;
    alter default privileges in schema public revoke all on sequences from anon;
    alter default privileges in schema public revoke all on functions from anon;
    begin
      alter default privileges for role supabase_admin in schema public
        revoke all on tables from anon;
      alter default privileges for role supabase_admin in schema public
        revoke all on sequences from anon;
      alter default privileges for role supabase_admin in schema public
        revoke all on functions from anon;
    exception
      when insufficient_privilege or undefined_object then null;
    end;
  end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    revoke all on all tables in schema public from authenticated;
    revoke all on all sequences in schema public from authenticated;
    revoke all on all routines in schema public from authenticated;
    alter default privileges in schema public revoke all on tables from authenticated;
    alter default privileges in schema public revoke all on sequences from authenticated;
    alter default privileges in schema public revoke all on functions from authenticated;
    begin
      alter default privileges for role supabase_admin in schema public
        revoke all on tables from authenticated;
      alter default privileges for role supabase_admin in schema public
        revoke all on sequences from authenticated;
      alter default privileges for role supabase_admin in schema public
        revoke all on functions from authenticated;
    exception
      when insufficient_privilege or undefined_object then null;
    end;
  end if;
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    revoke all on all tables in schema public from service_role;
    revoke all on all sequences in schema public from service_role;
    revoke all on all routines in schema public from service_role;
    alter default privileges in schema public revoke all on tables from service_role;
    alter default privileges in schema public revoke all on sequences from service_role;
    alter default privileges in schema public revoke all on functions from service_role;
    begin
      alter default privileges for role supabase_admin in schema public
        revoke all on tables from service_role;
      alter default privileges for role supabase_admin in schema public
        revoke all on sequences from service_role;
      alter default privileges for role supabase_admin in schema public
        revoke all on functions from service_role;
    exception
      when insufficient_privilege or undefined_object then null;
    end;
  end if;
  if to_regnamespace('realtime') is not null
     and exists (select 1 from pg_roles where rolname = 'authenticated') then
    grant execute on function public.ops_carry_may_join(text) to authenticated;
    if to_regprocedure('public.ops_live_may_receive(text)') is not null then
      grant execute on function public.ops_live_may_receive(text) to authenticated;
    end if;
  end if;
  if exists (
    select 1
      from (select 'relation' as kind, c.oid::regclass::text as name,
                   coalesce(c.relacl,
                            acldefault((case when c.relkind = 'S' then 's' else 'r' end)::"char",
                                       c.relowner)) as acl
              from pg_class c join pg_namespace n on n.oid = c.relnamespace
             where n.nspname = 'public' and c.relkind in ('r', 'p', 'v', 'm', 'f', 'S')
            union all
            select 'column', c.oid::regclass::text || '.' || quote_ident(t.attname), t.attacl
              from pg_attribute t
              join pg_class c on c.oid = t.attrelid
              join pg_namespace n on n.oid = c.relnamespace
             where n.nspname = 'public' and t.attnum > 0 and not t.attisdropped
               and t.attacl is not null
            union all
            select 'routine', p.oid::regprocedure::text, coalesce(p.proacl, acldefault('f', p.proowner))
              from pg_proc p join pg_namespace n on n.oid = p.pronamespace
             where n.nspname = 'public') o,
           aclexplode(o.acl) a
           -- PUBLIC on a relation or column, which every API role holds, where
           -- one exists; PUBLIC's execute on a routine is each definer's own
           -- migration's to revoke
     where ((a.grantee = 0 and o.kind <> 'routine'
             and exists (select 1 from pg_roles r
                          where r.rolname in ('anon', 'authenticated', 'service_role')))
            -- an API role itself, or any role one of them is a member of,
            -- inherited or SET only
            or exists (select 1 from pg_roles r
                        where r.rolname in ('anon', 'authenticated', 'service_role')
                          and pg_has_role(r.oid, a.grantee, 'member')))
       and not (pg_get_userbyid(a.grantee) = 'authenticated'
                and o.name in ('public.ops_carry_may_join(text)', 'ops_carry_may_join(text)',
                               'public.ops_live_may_receive(text)', 'ops_live_may_receive(text)'))
  ) or exists (
    -- an API role that is a member of an owner holds all the owner may do
    select 1
      from (select c.relowner as owner
              from pg_class c join pg_namespace n on n.oid = c.relnamespace
             where n.nspname = 'public'
            union all
            select p.proowner
              from pg_proc p join pg_namespace n on n.oid = p.pronamespace
             where n.nspname = 'public') w
     where exists (select 1 from pg_roles r
                    where r.rolname in ('anon', 'authenticated', 'service_role')
                      and pg_has_role(r.oid, w.owner, 'member'))
  ) or exists (
    -- a superuser, or a predefined role that reads, writes or maintains every
    -- table, reaches public without being named on it
    select 1
      from pg_roles r, pg_roles p
     where r.rolname in ('anon', 'authenticated', 'service_role')
       and p.oid <> r.oid
       and (p.rolsuper or p.rolname in ('pg_read_all_data', 'pg_write_all_data', 'pg_maintain'))
       and pg_has_role(r.oid, p.oid, 'member')
  ) then
    raise exception 'an API role may still reach a public table, sequence or function';
  end if;
end;
$$;
