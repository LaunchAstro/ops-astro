-- SPDX-License-Identifier: AGPL-3.0-only
--
-- #2700: refuse API-role privileges on relations outside `public`.
--
-- A routine in `public` may copy `public`'s rows into a table in another
-- schema, and nothing in the catalogue records what a routine's body writes,
-- so no check can follow the copy. An API role (`anon`, `authenticated`,
-- `service_role`) therefore reads or writes no relation outside `public`
-- unless the hosted platform owns it.
--
-- This block refuses, where an API role exists, default privileges for
-- tables or sequences made later in a schema outside `public`, `pg_catalog`
-- and `information_schema`, and any privilege on a table,
-- view, materialized view, foreign table or sequence outside `public`,
-- `pg_catalog` and `information_schema`, or on a column of one, for PUBLIC,
-- an API role or a role one is a member of (an owner's own privileges
-- included), unless its owner is
--   - a superuser other than the migrating role, or
--   - a role the migrating role is not a member of in any way.
-- Those are the platform's own (`supabase_admin`, `supabase_storage_admin`,
-- `supabase_auth_admin` and the rest): hosted `postgres` is a member of none
-- of them, and holds ADMIN on every role it makes, so a role a migration
-- made is checked. Two named exceptions:
--   - SELECT and INSERT on Realtime's `realtime.messages` for `authenticated`;
--   - PUBLIC's SELECT on the `pg_stat_statements` extension's two views,
--     where they belong to it and `pg_init_privs` records that grant as its
--     install's: on a hosted project `postgres` owns them. (ALTER EXTENSION
--     ... ADD writes a relation's privileges of the time there, so a
--     relation added to it, or another grant, is not let through.)
-- Any other extension's install grant still fails, as does a platform
-- privilege added later on a relation the migrating role may act for, until
-- it is named here.
-- It fails on the first privilege it finds, naming the grantee, privilege,
-- relation and owner. It changes nothing, reads the catalogue with
-- `search_path` set to `pg_catalog, pg_temp`, and puts the caller's back.
-- Plain Postgres, with no API role, passes it untouched.

do $$
declare
  caller_path pg_catalog.text := pg_catalog.current_setting('search_path');
  api pg_catalog.oid[];
  mig pg_catalog.oid[];
  hit pg_catalog.text;
begin
  set local search_path = pg_catalog, pg_temp;

  select array_agg(oid) into api
    from pg_roles where rolname in ('anon', 'authenticated', 'service_role');

  if api is not null then
    select array_agg(oid) into mig from pg_roles where rolname in (current_user, session_user);
    select x.h into hit from (
    select format('%s %s%s on %s, owned by %s',
                  case when g.grantee = 0 then 'PUBLIC' else pg_get_userbyid(g.grantee) end,
                  g.privilege_type, case when l.col is null then '' else format(' (%s)', l.col) end, c.oid::regclass,
                  pg_get_userbyid(c.relowner)) as h
      from pg_class c
      join pg_namespace n on n.oid = c.relnamespace
      join pg_roles o on o.oid = c.relowner
      cross join lateral (
        select coalesce(c.relacl,
                        acldefault(case when c.relkind = 'S' then 's'::"char" else 'r'::"char" end, c.relowner)) as acl,
               null::name as col, 0 as sub
        union all
        select t.attacl, t.attname, t.attnum from pg_attribute t
         where t.attrelid = c.oid and t.attnum > 0 and not t.attisdropped
           and t.attacl is not null) l
      cross join lateral aclexplode(l.acl) g
     where c.relkind in ('r', 'p', 'v', 'm', 'f', 'S')
       and n.nspname not in ('public', 'pg_catalog', 'information_schema')
       and not (o.rolsuper and not o.oid = any (mig))
       and exists (select 1 from unnest(mig) m(x) where pg_has_role(m.x, o.oid, 'member'))
       and (g.grantee = 0 or exists (select 1 from unnest(api) a(x)
                                     where pg_has_role(a.x, g.grantee, 'member')))
       and not (n.nspname = 'realtime' and c.relname = 'messages'
                and g.grantee <> 0 and pg_get_userbyid(g.grantee) = 'authenticated'
                and g.privilege_type in ('SELECT', 'INSERT'))
       and not (exists (select 1 from pg_depend d
                          join pg_extension e on e.oid = d.refobjid
                         where d.classid = 'pg_class'::regclass and d.objid = c.oid
                           and d.refclassid = 'pg_extension'::regclass and d.deptype = 'e'
                           and e.extname = 'pg_stat_statements')
                and c.relname in ('pg_stat_statements', 'pg_stat_statements_info')
                and l.sub = 0 and g.grantee = 0 and g.privilege_type = 'SELECT'
                and exists (select 1 from pg_init_privs i
                             cross join lateral aclexplode(i.initprivs) p
                             where i.classoid = 'pg_class'::regclass and i.objoid = c.oid
                               and i.objsubid = l.sub
                               and p.grantee = g.grantee and p.privilege_type = g.privilege_type))
    union all
    select format('%s %s on new %s in %s, by default for %s',
                  case when g.grantee = 0 then 'PUBLIC' else pg_get_userbyid(g.grantee) end,
                  g.privilege_type, case d.defaclobjtype when 'S' then 'sequences' else 'tables' end,
                  n.oid::regnamespace, pg_get_userbyid(d.defaclrole))
      from pg_default_acl d
      join pg_namespace n on n.oid = d.defaclnamespace
      join pg_roles o on o.oid = d.defaclrole
      cross join lateral aclexplode(d.defaclacl) g
     where d.defaclobjtype in ('r', 'S')
       and n.nspname not in ('public', 'pg_catalog', 'information_schema')
       and not (o.rolsuper and not o.oid = any (mig))
       and exists (select 1 from unnest(mig) m(x) where pg_has_role(m.x, o.oid, 'member'))
       and (g.grantee = 0 or exists (select 1 from unnest(api) a(x)
                                     where pg_has_role(a.x, g.grantee, 'member')))) x
     order by 1
     limit 1;
    if hit is not null then
      raise exception 'an API role may reach public through a relation outside public: %', hit;
    end if;
  end if;

  perform pg_catalog.set_config('search_path', caller_path, true);
end;
$$;
