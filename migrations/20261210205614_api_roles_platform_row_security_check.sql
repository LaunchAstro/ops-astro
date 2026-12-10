-- SPDX-License-Identifier: AGPL-3.0-only
--
-- Platform ownership does not protect an API-granted table with row security
-- disabled. A partition granted directly needs its own row security; its
-- parent's setting only governs access through the parent. No platform
-- exceptions are admitted without a separately reviewed identity and grants.
-- This checks the disabled setting, not policy correctness or BYPASSRLS.
-- It reads catalogues only and leaves plain Postgres without API roles alone.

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
    select format('%s %s on %s',
                  case when a.grantee = 0 then 'PUBLIC' else pg_get_userbyid(a.grantee) end,
                  a.privilege_type, c.oid::regclass)
      into hit
      from pg_class c
      join pg_namespace n on n.oid = c.relnamespace
      cross join lateral (
        select coalesce(c.relacl, acldefault('r', c.relowner)) as acl
        union all select acldefault('r', c.relowner)
        union all select t.attacl from pg_attribute t
                   where t.attrelid = c.oid and t.attnum > 0 and not t.attisdropped) l
      cross join lateral aclexplode(l.acl) a
     where c.relkind in ('r', 'p') and not c.relrowsecurity
       and n.nspname not in ('public', 'pg_catalog', 'information_schema')
       and (a.grantee = 0 or exists (
         select 1 from unnest(api) x where pg_has_role(x, a.grantee, 'member')))
     order by n.nspname, c.relname, a.grantee, a.privilege_type
     limit 1;
    if hit is not null then
      raise exception 'an API role may reach public through an outside table with row security disabled'
        using detail = hit;
    end if;
  end if;
  perform pg_catalog.set_config('search_path', caller_path, true);
end;
$$;
