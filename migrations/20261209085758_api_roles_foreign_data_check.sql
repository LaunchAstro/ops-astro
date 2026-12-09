-- SPDX-License-Identifier: AGPL-3.0-only
--
-- #2699: refuse API-role reach into `public` through foreign data.
--
-- A foreign table can point back at this database (`postgres_fdw` over a
-- loopback server), so whoever reads or writes one reaches whatever its
-- server and the reader's user mapping reach, `public` included, and no
-- dependency records which table that is. 20261209000000 and the checks
-- before it refuse a user mapping an API role owns, but not one for PUBLIC,
-- nor USAGE on a server or wrapper, nor a privilege on a foreign table or on
-- a relation over one.
--
-- This block refuses, where an API role (`anon`, `authenticated`,
-- `service_role`) exists:
--   - a user mapping for PUBLIC, on any server;
--   - a user mapping for an API role or a role one is a member of (it may
--     set that role and connect as it);
--   - a user mapping for any other role but the migrating role and the
--     platform's superusers: a definer or cascade trigger that role owns
--     may import a foreign table at run time, which no catalogue shows
--     beforehand;
--   - USAGE on a foreign server or foreign-data wrapper, or owning one, for
--     PUBLIC or any role but the migrating role and the platform's
--     superusers: such a role may make its own server and user mapping at
--     run time, inside a definer or cascade trigger it owns. An owner
--     counts whatever the ACL says: one that revoked its own USAGE may
--     grant it back;
--   - a routine of the `dblink` extension that PUBLIC (as installed) or any
--     role but the migrating role and the superusers may run: with a
--     password in a connection string it opens a session with no server
--     or mapping at all. Its owner counts too, as for a server;
--   - any privilege on a foreign table, or a column of one, for PUBLIC, an
--     API role or a role one is a member of;
--   - any privilege, for those, on a relation that reads or writes a
--     foreign table: a view or materialized view over one, at any depth, a
--     table whose row security policy reads one, or a table with a foreign
--     partition or inheritance child (a grant on a parent reaches them with
--     no check of their own).
-- User mappings are read through `pg_user_mappings`, which any role may
-- read; `pg_user_mapping` is a superuser's only.
-- It fails on the first route it finds, naming the route, with the object
-- and role in the detail. It changes nothing, reads the catalogue with
-- `search_path` set to `pg_catalog, pg_temp`, and puts the caller's back.
-- Plain Postgres, with no API role, passes it untouched.

do $$
declare
  caller_path pg_catalog.text := pg_catalog.current_setting('search_path');
  api pg_catalog.oid[];
  mig pg_catalog.oid[];
  route pg_catalog.text;
  hit pg_catalog.text;
begin
  set local search_path = pg_catalog, pg_temp;

  select array_agg(oid) into api
    from pg_roles where rolname in ('anon', 'authenticated', 'service_role');

  if api is not null then
    select array_agg(oid) into mig from pg_roles where rolname in (current_user, session_user);
    with recursive over(rel, foreign_rel) as (
      select c.oid, c.oid from pg_class c where c.relkind = 'f'
      union
      select s.rel, o.foreign_rel
        from over o
        cross join lateral (
          select x.ev_class as rel
            from pg_depend d
            join pg_rewrite x on x.oid = d.objid
           where d.classid = 'pg_rewrite'::regclass
             and d.refclassid = 'pg_class'::regclass and d.refobjid = o.rel
             and x.ev_class <> o.rel
          union all
          select y.polrelid
            from pg_depend d
            join pg_policy y on y.oid = d.objid
           where d.classid = 'pg_policy'::regclass
             and d.refclassid = 'pg_class'::regclass and d.refobjid = o.rel
             and y.polrelid <> o.rel
          union all
          select i.inhparent from pg_inherits i where i.inhrelid = o.rel) s),
    found(route, hit) as (
      select 'a user mapping for PUBLIC', format('PUBLIC on server %s', m.srvname)
        from pg_user_mappings m
       where m.umuser = 0
      union all
      select 'a user mapping for an API role',
             format('%s on server %s, which %s may use', pg_get_userbyid(m.umuser), m.srvname,
                    pg_get_userbyid(a.x))
        from pg_user_mappings m
        cross join unnest(api) a(x)
       where m.umuser <> 0 and pg_has_role(a.x, m.umuser, 'member')
      union all
      select 'a user mapping for a role other than the migrating role',
             format('%s on server %s', pg_get_userbyid(m.umuser), m.srvname)
        from pg_user_mappings m
        join pg_roles u on u.oid = m.umuser
       where not u.oid = any (mig)
         and not u.rolsuper
         and not exists (select 1 from unnest(api) a(x) where pg_has_role(a.x, u.oid, 'member'))
      union all
      select 'USAGE on a foreign server',
             format('%s on server %s', case when g.grantee = 0 then 'PUBLIC'
                                            else pg_get_userbyid(g.grantee) end, s.srvname)
        from pg_foreign_server s
        cross join lateral (select x.grantee from aclexplode(coalesce(s.srvacl, acldefault('S', s.srvowner))) x
                            union select s.srvowner) g
       where g.grantee = 0 or not exists (select 1 from pg_roles u
                                           where u.oid = g.grantee and (u.rolsuper or u.oid = any (mig)))
      union all
      select 'USAGE on a foreign-data wrapper',
             format('%s on wrapper %s', case when g.grantee = 0 then 'PUBLIC'
                                             else pg_get_userbyid(g.grantee) end, w.fdwname)
        from pg_foreign_data_wrapper w
        cross join lateral (select x.grantee from aclexplode(coalesce(w.fdwacl, acldefault('F', w.fdwowner))) x
                            union select w.fdwowner) g
       where g.grantee = 0 or not exists (select 1 from pg_roles u
                                           where u.oid = g.grantee and (u.rolsuper or u.oid = any (mig)))
      union all
      select 'a dblink routine a role other than the migrating role may run',
             format('%s may run %s', case when g.grantee = 0 then 'PUBLIC'
                                          else pg_get_userbyid(g.grantee) end, f.oid::regprocedure)
        from pg_extension e
        join pg_depend d on d.refclassid = 'pg_extension'::regclass and d.refobjid = e.oid
                        and d.classid = 'pg_proc'::regclass and d.deptype = 'e'
        join pg_proc f on f.oid = d.objid
        cross join lateral (select x.grantee from aclexplode(coalesce(f.proacl, acldefault('f', f.proowner))) x
                            union select f.proowner) g
       where e.extname = 'dblink'
         and (g.grantee = 0 or not exists (select 1 from pg_roles u
                                            where u.oid = g.grantee and (u.rolsuper or u.oid = any (mig))))
      union all
      select case when o.rel = o.foreign_rel then 'a privilege on a foreign table'
                  else 'a relation over a foreign table' end,
             format('%s %s on %s%s', case when g.grantee = 0 then 'PUBLIC'
                                          else pg_get_userbyid(g.grantee) end,
                    g.privilege_type, o.rel::regclass,
                    case when o.rel = o.foreign_rel then ''
                         else format(', over foreign table %s', o.foreign_rel::regclass) end)
        from over o
        join pg_class c on c.oid = o.rel
        cross join lateral (
          select coalesce(c.relacl, acldefault('r', c.relowner)) as acl
          union all
          select t.attacl from pg_attribute t
           where t.attrelid = c.oid and t.attnum > 0 and not t.attisdropped) l
        cross join lateral aclexplode(l.acl) g
       where g.grantee = 0 or exists (select 1 from unnest(api) a(x)
                                       where pg_has_role(a.x, g.grantee, 'member')))
    select found.route, found.hit into route, hit
      from found
     order by found.route, found.hit
     limit 1;
    if hit is not null then
      raise exception 'an API role may reach public through %', route
        using detail = hit;
    end if;
  end if;

  perform pg_catalog.set_config('search_path', caller_path, true);
end;
$$;
