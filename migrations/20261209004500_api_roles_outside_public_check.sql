-- SPDX-License-Identifier: AGPL-3.0-only
--
-- #2700: refuse API-role privileges on data outside `public`.
--
-- A routine in `public` may copy `public`'s rows into a table in another
-- schema, or into a large object, and nothing in the catalogue records what
-- a routine's body writes, so no check can follow the copy. An API role
-- (`anon`, `authenticated`, `service_role`) therefore reads or writes no
-- data outside `public` unless the hosted platform owns and granted it.
--
-- This block refuses, where an API role exists, for PUBLIC, an API role or
-- a role one is a member of:
--   - any privilege on a table, view, materialized view, foreign table,
--     sequence or toast table outside `public`, `pg_catalog` and
--     `information_schema`, or on a column of one (an owner's own
--     privileges included);
--   - default privileges for tables or sequences made later in a schema
--     outside those three, by a role that may make them there (Supabase
--     sets defaults for `postgres` in `storage`, where it may not);
--   - any privilege on a large object;
-- unless the owner, and the grantor of that privilege, each pass as the
-- platform's: a superuser other than the migrating role, or one of the
-- named platform owners `supabase_auth_admin`, `supabase_storage_admin`,
-- `supabase_realtime_admin`, `supabase_functions_admin` that the migrating
-- role is no member of in any way. Hosted `postgres` is a member of none of
-- them, and may make roles it is then no member of (a role made by a role it
-- drops), so any other owner is checked; a new platform owner is one
-- reviewed line here. Two named exceptions:
--   - SELECT and INSERT on Realtime's `realtime.messages` for
--     `authenticated`, while no other API role is a member of it;
--   - PUBLIC's SELECT on the `pg_stat_statements` extension's two views,
--     where they belong to it and `pg_init_privs` records that grant as its
--     install's: on a hosted project `postgres` owns them. (ALTER EXTENSION
--     ... ADD writes a relation's privileges of the time there, so a
--     relation added to it, or another grant, is not let through.)
-- Any other extension's install grant still fails, as does a platform
-- privilege added later where the owner or grantor does not pass, until it
-- is named here.
-- It fails on the first privilege it finds, naming the grantee, privilege,
-- object and owner. It changes nothing, reads the catalogue with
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
    with exempt(role) as (
      select r.oid from pg_roles r
       where (r.rolsuper and not r.oid = any (mig))
          or (r.rolname in ('supabase_auth_admin', 'supabase_storage_admin',
                            'supabase_realtime_admin', 'supabase_functions_admin')
              and not exists (select 1 from unnest(mig) m(x) where pg_has_role(m.x, r.oid, 'member')))),
    reached(role) as (
      select 0::oid
      union
      select r.oid from pg_roles r
       where exists (select 1 from unnest(api) a(x) where pg_has_role(a.x, r.oid, 'member'))),
    found(h) as (
      select format('%s %s%s on %s, owned by %s',
                    case when g.grantee = 0 then 'PUBLIC' else pg_get_userbyid(g.grantee) end,
                    g.privilege_type, case when l.col is null then '' else format(' (%s)', l.col) end,
                    c.oid::regclass, pg_get_userbyid(c.relowner))
        from pg_class c
        join pg_namespace n on n.oid = c.relnamespace
        cross join lateral (
          -- a toast table's owner is its table's, counted there
          select coalesce(c.relacl,
                          case when c.relkind <> 't'
                               then acldefault(case when c.relkind = 'S' then 's'::"char"
                                                    else 'r'::"char" end, c.relowner) end) as acl,
                 null::name as col, 0 as sub
          union all
          select t.attacl, t.attname, t.attnum from pg_attribute t
           where t.attrelid = c.oid and t.attnum > 0 and not t.attisdropped
             and t.attacl is not null) l
        cross join lateral aclexplode(l.acl) g
       where c.relkind in ('r', 'p', 'v', 'm', 'f', 'S', 't')
         and n.nspname not in ('public', 'pg_catalog', 'information_schema')
         and g.grantee in (select role from reached)
         and not (c.relowner in (select role from exempt) and g.grantor in (select role from exempt))
         and not (n.nspname = 'realtime' and c.relname = 'messages'
                  and g.grantee <> 0 and pg_get_userbyid(g.grantee) = 'authenticated'
                  and g.privilege_type in ('SELECT', 'INSERT')
                  and not exists (select 1 from unnest(api) a(x)
                                   where a.x <> g.grantee and pg_has_role(a.x, g.grantee, 'member')))
         and not (c.relname in ('pg_stat_statements', 'pg_stat_statements_info')
                  and l.sub = 0 and g.grantee = 0 and g.privilege_type = 'SELECT'
                  and exists (select 1 from pg_depend d
                                join pg_extension e on e.oid = d.refobjid
                               where d.classid = 'pg_class'::regclass and d.objid = c.oid
                                 and d.refclassid = 'pg_extension'::regclass and d.deptype = 'e'
                                 and e.extname = 'pg_stat_statements')
                  and exists (select 1 from pg_init_privs i
                               cross join lateral aclexplode(i.initprivs) p
                               where i.classoid = 'pg_class'::regclass and i.objoid = c.oid
                                 and i.objsubid = 0
                                 and p.grantee = 0 and p.privilege_type = 'SELECT'))
      union all
      select format('%s %s on new %s in %s, by default for %s',
                    case when g.grantee = 0 then 'PUBLIC' else pg_get_userbyid(g.grantee) end,
                    g.privilege_type, case d.defaclobjtype when 'S' then 'sequences' else 'tables' end,
                    n.oid::regnamespace, pg_get_userbyid(d.defaclrole))
        from pg_default_acl d
        join pg_namespace n on n.oid = d.defaclnamespace
        cross join lateral aclexplode(d.defaclacl) g
       where d.defaclobjtype in ('r', 'S')
         and n.nspname not in ('public', 'pg_catalog', 'information_schema')
         and g.grantee in (select role from reached)
         and d.defaclrole not in (select role from exempt)
         and has_schema_privilege(d.defaclrole, n.oid, 'CREATE')
      union all
      select format('%s %s on large object %s, owned by %s',
                    case when g.grantee = 0 then 'PUBLIC' else pg_get_userbyid(g.grantee) end,
                    g.privilege_type, m.oid, pg_get_userbyid(m.lomowner))
        from pg_largeobject_metadata m
        cross join lateral aclexplode(coalesce(m.lomacl, acldefault('L', m.lomowner))) g
       where g.grantee in (select role from reached)
         and not (m.lomowner in (select role from exempt) and g.grantor in (select role from exempt)))
    select found.h into hit from found order by 1 limit 1;
    if hit is not null then
      raise exception 'an API role may reach public through a privilege outside public: %', hit;
    end if;
  end if;

  perform pg_catalog.set_config('search_path', caller_path, true);
end;
$$;
