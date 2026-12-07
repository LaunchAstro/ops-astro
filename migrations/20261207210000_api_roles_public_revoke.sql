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
-- ignores it. So every table, sequence and function privilege in `public` is
-- revoked from the three roles by name, the defaults that grant them are
-- withdrawn for the migrating role (and for the platform's own role where the
-- migrating role may), and the two receive checks are granted back to
-- `authenticated` where Realtime is installed.
--
-- Plain Postgres and the self-hosted server have none of these roles, and the
-- block does nothing there. Any API role still named on a `public` table,
-- sequence or function afterwards, but the two checks, fails the migration.
--
-- The check reads grants that name the three roles. The execute Postgres gives
-- `public` on every new function is each definer's own migration's to revoke
-- (`tests/tenancy/hosted-definer-grants.test.ts` holds that). The defaults are
-- withdrawn for the role running this migration (and the platform's where it
-- may); an object another role makes in `public` later keeps that role's own.

do $$
declare
  api_role text;
  kind text;
begin
  foreach api_role in array array['anon', 'authenticated', 'service_role'] loop
    if exists (select 1 from pg_roles where rolname = api_role) then
      foreach kind in array array['tables', 'sequences', 'functions'] loop
        execute format('revoke all on all %s in schema public from %I', kind, api_role);
        execute format('alter default privileges in schema public revoke all on %s from %I',
                       kind, api_role);
        begin
          execute format('alter default privileges for role supabase_admin in schema public
                            revoke all on %s from %I', kind, api_role);
        exception
          when insufficient_privilege or undefined_object then null;
        end;
      end loop;
    end if;
  end loop;
  if to_regnamespace('realtime') is not null
     and exists (select 1 from pg_roles where rolname = 'authenticated') then
    execute 'grant execute on function public.ops_carry_may_join(text) to authenticated';
    if to_regprocedure('public.ops_live_may_receive(text)') is not null then
      execute 'grant execute on function public.ops_live_may_receive(text) to authenticated';
    end if;
  end if;
  if exists (
    select 1
      from (select c.oid::regclass::text as name, coalesce(c.relacl, acldefault((case when c.relkind = 'S' then 's' else 'r' end)::"char", c.relowner)) as acl
              from pg_class c join pg_namespace n on n.oid = c.relnamespace
             where n.nspname = 'public' and c.relkind in ('r', 'p', 'v', 'm', 'S')
            union all
            select p.oid::regprocedure::text, coalesce(p.proacl, acldefault('f', p.proowner))
              from pg_proc p join pg_namespace n on n.oid = p.pronamespace
             where n.nspname = 'public') o,
           aclexplode(o.acl) a
     where pg_get_userbyid(a.grantee) in ('anon', 'authenticated', 'service_role')
       and not (pg_get_userbyid(a.grantee) = 'authenticated'
                and o.name in ('public.ops_carry_may_join(text)', 'ops_carry_may_join(text)',
                               'public.ops_live_may_receive(text)', 'ops_live_may_receive(text)'))
  ) then
    raise exception 'an API role is still named on a public table, sequence or function';
  end if;
end;
$$;
