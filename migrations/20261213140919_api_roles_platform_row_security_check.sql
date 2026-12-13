-- SPDX-License-Identifier: AGPL-3.0-only
--
-- An API-granted outside table with row security disabled refuses. Directly
-- granted partitions need their own row security. The two reviewed exceptions
-- below pin the production API ACLs, including owner, grantor and grant options.
-- They apply only while the migrator cannot assume the platform owner. Vault
-- disposition is tracked in #3101. Any other reached grant or pin drift refuses.
-- This checks the disabled setting, not policy correctness or BYPASSRLS.
-- Catalogue-only; plain Postgres without API roles is unchanged.

do $$
declare
  caller_path pg_catalog.text := pg_catalog.current_setting('search_path');
  api pg_catalog.oid[];
  hit pg_catalog.text;
begin
  set local search_path = pg_catalog, pg_temp;
  select array_agg(oid) into api
    from pg_roles where rolname in ('anon', 'authenticated', 'service_role');

  if api is not null then
    with reviewed(schema_name, relation_name, owner_name, grantee_name, privilege) as (
      values ('vault', 'secrets', 'supabase_admin', 'service_role', 'SELECT'),
             ('vault', 'secrets', 'supabase_admin', 'service_role', 'DELETE'),
             ('realtime', 'subscription', 'supabase_realtime_admin', 'anon', 'SELECT'),
             ('realtime', 'subscription', 'supabase_realtime_admin', 'authenticated', 'SELECT'),
             ('realtime', 'subscription', 'supabase_realtime_admin', 'service_role', 'SELECT')
    ), outside_tables as (
      select c.*, n.nspname
        from pg_class c join pg_namespace n on n.oid = c.relnamespace
       where c.relkind in ('r', 'p') and not c.relrowsecurity
         and n.nspname not in ('public', 'pg_catalog', 'information_schema')
    ), reached_acl as (
      select distinct c.oid, l.attnum, a.*
        from outside_tables c
        cross join lateral (
          select 0 as attnum, coalesce(c.relacl, acldefault('r', c.relowner)) as acl
          union all select 0, acldefault('r', c.relowner)
          union all select t.attnum, t.attacl from pg_attribute t
                     where t.attrelid = c.oid and t.attnum > 0 and not t.attisdropped) l
        cross join lateral aclexplode(l.acl) a
       where a.grantee = 0 or exists (
         select 1 from unnest(api) x where pg_has_role(x, a.grantee, 'member'))
    ), exact_exceptions as (
      select c.oid
        from outside_tables c join reached_acl a on a.oid = c.oid
       where c.relkind = 'r'
         and not pg_has_role(current_user, c.relowner, 'member')
         and not pg_has_role(session_user, c.relowner, 'member')
       group by c.oid, c.nspname, c.relname, c.relowner
      having count(*) = (select count(*) from reviewed r
                          where r.schema_name = c.nspname and r.relation_name = c.relname)
         and bool_and(a.attnum = 0 and not a.is_grantable and a.grantor = c.relowner
           -- A pinned grantee must not become a route for another API role.
           and not exists (select 1 from unnest(api) x
                            where x <> a.grantee and pg_has_role(x, a.grantee, 'member'))
           and exists (select 1 from reviewed r
                        where r.schema_name = c.nspname and r.relation_name = c.relname
                          and r.owner_name = pg_get_userbyid(c.relowner)
                          and r.grantee_name = pg_get_userbyid(a.grantee)
                          and r.privilege = a.privilege_type))
    )
    select format('%s %s on %s',
                  case when a.grantee = 0 then 'PUBLIC' else pg_get_userbyid(a.grantee) end,
                  a.privilege_type, c.oid::regclass)
      into hit
      from outside_tables c join reached_acl a on a.oid = c.oid
     where not exists (select 1 from exact_exceptions e where e.oid = c.oid)
     order by c.nspname, c.relname, a.grantee, a.privilege_type
     limit 1;
    if hit is not null then
      raise exception 'an API role may reach public through an outside table with row security disabled'
        using detail = hit;
    end if;
  end if;
  perform pg_catalog.set_config('search_path', caller_path, true);
end;
$$;
