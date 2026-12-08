-- SPDX-License-Identifier: AGPL-3.0-only
--
-- #2682, #2683, #2684 and #2685: refuse reach into `public` that goes around
-- 20261208150000's check.
--
-- 20261208150000 refuses reach into `public` that names no API role (`anon`,
-- `authenticated`, `service_role`). The races on it found more:
--   - #2684: the REPLICATION attribute, on an API role or a role one is a
--     member of, decodes every change in `public` on a server running logical
--     decoding, as hosted projects do; `pg_monitor` and `pg_read_all_stats`
--     show other sessions' queries, values included.
--   - #2682: a view, materialized view or rule in another schema reads or
--     writes a `public` table with its owner's rights, and a security definer
--     routine runs with its owner's: one an API role may run, or an aggregate
--     built on one, reaches whatever its owner reaches.
--   - #2685: the owner of the schema of a checked relation, or of a function,
--     type, collation or relation a `public` relation depends on (a column's
--     type, a default, a generated column, a constraint, a trigger, a policy,
--     an index), or of that object's schema, can drop it, and the cascade
--     takes the column or table with it; the owner of a trigger's function can
--     replace what it runs.
--   - #2683: defaults granting PUBLIC or an API role new tables or sequences
--     belong to roles other than the migrating role too.
--
-- This block runs every check of 20261208150000 again, widened:
--   - the relations it checks also take in every view, materialized view and
--     table with a rule that reads or writes one of them, in any schema and
--     through other such views to any depth, `security_invoker` or not, as a
--     `public` view is checked;
--   - the owners it checks also take in those relations' schemas and what
--     they depend on, through types to any depth, and those objects' schemas;
-- and adds REPLICATION, the two predefined roles, routines that run as an
-- owner who reaches `public`, and every other role's defaults.
--
-- A superuser other than the migrating role is the hosted platform's own: a
-- migration on a hosted project can neither make one nor act as one, and the
-- platform keeps defaults and definers there that the migrating role may not
-- change. Their defaults and definers are not refused. `service_role`'s
-- BYPASSRLS is the platform's design, and is not refused either.
--
-- Like 20261208150000 it changes nothing, reads the catalogue with
-- `search_path` set to `pg_catalog, pg_temp` and puts the caller's back when
-- it passes, takes the migrating role as both the session's role and the
-- current one, and reads nothing where no API role exists (plain Postgres and
-- the self-hosted server). It fails on the first route it finds, naming the
-- route in its message and the object or role in its detail, and the deploy
-- stops with nothing applied.
--
-- `tests/tenancy/hosted-api-role-indirect-reach.test.ts` plants the new
-- routes; `tests/tenancy/hosted-api-role-reach.test.ts` plants the earlier ones
-- against this check too.

do $$
declare
  caller_path pg_catalog.text := pg_catalog.current_setting('search_path');
  api pg_catalog.oid[];
  mig pg_catalog.oid[];
  rels pg_catalog.oid[];
  own_oids pg_catalog.oid[];
  own_names pg_catalog.text[];
  hit pg_catalog.text;
begin
  set local search_path = pg_catalog, pg_temp;

  select array_agg(oid) into api
    from pg_roles where rolname in ('anon', 'authenticated', 'service_role');

  if api is not null then
    select array_agg(oid) into mig from pg_roles where rolname in (current_user, session_user);

    -- a superuser: an API role that is one, or is a member of one
    select format('%s is a member of %s', r.rolname, s.rolname) into hit
      from pg_roles r join pg_roles s on s.rolsuper
     where r.oid = any (api) and pg_has_role(r.oid, s.oid, 'member')
     limit 1;
    if hit is not null then
      raise exception 'an API role may reach public through a superuser'
        using detail = hit;
    end if;

    -- REPLICATION, which decodes every change, on an API role or a role one
    -- is a member of
    select format('%s is a member of %s, which has REPLICATION', r.rolname, s.rolname) into hit
      from pg_roles r join pg_roles s on s.rolreplication
     where r.oid = any (api) and pg_has_role(r.oid, s.oid, 'member')
     limit 1;
    if hit is not null then
      raise exception 'an API role may reach public through REPLICATION'
        using detail = hit;
    end if;

    -- a predefined role that reaches every table, data outside the grants,
    -- or other sessions' queries
    select format('%s is a member of %s', r.rolname, p.rolname) into hit
      from pg_roles r
      join pg_roles p on p.rolname in ('pg_read_all_data', 'pg_write_all_data', 'pg_maintain',
                                       'pg_execute_server_program', 'pg_read_server_files',
                                       'pg_write_server_files', 'pg_monitor', 'pg_read_all_stats')
     where r.oid = any (api) and pg_has_role(r.oid, p.oid, 'member')
     limit 1;
    if hit is not null then
      raise exception 'an API role may reach public through a predefined role'
        using detail = hit;
    end if;

    -- public's relations and every partition or child of one, in any schema,
    -- then every relation any of those inherits from, then every view,
    -- materialized view or table whose rule reads or writes one of them
    with recursive pub as (
      select c.oid
        from pg_class c join pg_namespace n on n.oid = c.relnamespace
       where n.nspname = 'public' and c.relkind in ('r', 'p', 'v', 'm', 'f', 'S')),
    down(oid) as (
      select oid from pub
      union
      select i.inhrelid from pg_inherits i join down on down.oid = i.inhparent),
    up(oid) as (
      select oid from down
      union
      select i.inhparent from pg_inherits i join up on up.oid = i.inhrelid),
    ruled(oid) as (
      select oid from up
      union
      select w.ev_class
        from ruled
        join pg_depend d on d.refclassid = 'pg_class'::regclass and d.refobjid = ruled.oid
                        and d.classid = 'pg_rewrite'::regclass
        join pg_rewrite w on w.oid = d.objid)
    select array_agg(oid) into rels from ruled;

    -- a grant naming an API role, or a role one is a member of, on one of
    -- those relations, a column of one or a public routine, but the two
    -- Realtime receive checks for authenticated; or in the migrating role's
    -- defaults
    select o.name || ' to ' || pg_get_userbyid(a.grantee) into hit
      from (select c.oid::regclass::text as name,
                   coalesce(c.relacl,
                            acldefault((case when c.relkind = 'S' then 's' else 'r' end)::"char",
                                       c.relowner)) as acl
              from pg_class c
             where c.oid = any (rels)
            union all
            select c.oid::regclass::text || '.' || quote_ident(t.attname), t.attacl
              from pg_attribute t join pg_class c on c.oid = t.attrelid
             where c.oid = any (rels) and t.attnum > 0 and not t.attisdropped
            union all
            select p.oid::regprocedure::text, coalesce(p.proacl, acldefault('f', p.proowner))
              from pg_proc p join pg_namespace n on n.oid = p.pronamespace
             where n.nspname = 'public'
            union all
            select 'the defaults of ' || pg_get_userbyid(d.defaclrole), d.defaclacl
              from pg_default_acl d
             where d.defaclrole = any (mig)
               and (d.defaclnamespace = 0
                    or d.defaclnamespace = (select oid from pg_namespace where nspname = 'public'))) o
      cross join lateral aclexplode(o.acl) a
     where a.grantee <> 0
       and exists (select 1 from unnest(api) x where pg_has_role(x, a.grantee, 'member'))
       and not (pg_get_userbyid(a.grantee) = 'authenticated'
                and o.name in ('public.ops_carry_may_join(text)', 'ops_carry_may_join(text)',
                               'public.ops_live_may_receive(text)', 'ops_live_may_receive(text)'))
     limit 1;
    if hit is not null then
      raise exception 'an API role may reach public through a privilege naming it'
        using detail = hit;
    end if;

    -- PUBLIC, which every API role holds, on one of those relations or a
    -- column of one
    select o.name into hit
      from (select c.oid::regclass::text as name, c.relacl as acl
              from pg_class c
             where c.oid = any (rels)
            union all
            select c.oid::regclass::text || '.' || quote_ident(t.attname), t.attacl
              from pg_attribute t join pg_class c on c.oid = t.attrelid
             where c.oid = any (rels) and t.attnum > 0 and not t.attisdropped) o
      cross join lateral aclexplode(o.acl) a
     where a.grantee = 0
     limit 1;
    if hit is not null then
      raise exception 'an API role may reach public through a grant to PUBLIC'
        using detail = hit;
    end if;

    -- every owner that may drop, swap or grant itself back what public shows:
    -- of those relations and their schemas, of a public routine, of schema
    -- public, of the database, and of every function, type, collation or
    -- relation those relations, their columns, defaults, constraints,
    -- triggers, policies, rules and indexes depend on (through a type's
    -- columns and constraints to any depth), and of those objects' schemas
    with recursive part(classid, objid) as (
      select 'pg_class'::regclass::oid, c from unnest(rels) c
      union all
      select 'pg_class'::regclass::oid, i.indexrelid from pg_index i where i.indrelid = any (rels)
      union all
      select 'pg_attrdef'::regclass::oid, a.oid from pg_attrdef a where a.adrelid = any (rels)
      union all
      select 'pg_constraint'::regclass::oid, k.oid from pg_constraint k where k.conrelid = any (rels)
      union all
      select 'pg_trigger'::regclass::oid, t.oid from pg_trigger t where t.tgrelid = any (rels)
      union all
      select 'pg_policy'::regclass::oid, p.oid from pg_policy p where p.polrelid = any (rels)
      union all
      select 'pg_rewrite'::regclass::oid, w.oid from pg_rewrite w where w.ev_class = any (rels)),
    dep(classid, objid) as (
      select d.refclassid, d.refobjid
        from part join pg_depend d on d.classid = part.classid and d.objid = part.objid
       where d.refclassid in ('pg_proc'::regclass, 'pg_type'::regclass,
                              'pg_collation'::regclass, 'pg_class'::regclass)
      union
      select d.refclassid, d.refobjid
        from dep
        cross join lateral (
          select dep.classid, dep.objid
          union all
          select 'pg_class'::regclass::oid, t.typrelid
            from pg_type t
           where dep.classid = 'pg_type'::regclass and t.oid = dep.objid and t.typrelid <> 0
          union all
          select 'pg_constraint'::regclass::oid, k.oid
            from pg_constraint k
           where dep.classid = 'pg_type'::regclass and k.contypid = dep.objid) s
        join pg_depend d on d.classid = s.classid and d.objid = s.objid
       where d.refclassid in ('pg_proc'::regclass, 'pg_type'::regclass,
                              'pg_collation'::regclass, 'pg_class'::regclass)),
    obj(owner, name, nsp) as (
      select c.relowner, c.oid::regclass::text, c.relnamespace
        from pg_class c where c.oid = any (rels)
      union all
      select p.proowner, p.oid::regprocedure::text, p.pronamespace
        from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where n.nspname = 'public'
      union all
      select coalesce(p.proowner, t.typowner, l.collowner, c.relowner),
             coalesce('function ' || p.oid::regprocedure::text, 'type ' || t.oid::regtype::text,
                      'collation ' || l.oid::regcollation::text, c.oid::regclass::text),
             coalesce(p.pronamespace, t.typnamespace, l.collnamespace, c.relnamespace)
        from dep
        left join pg_proc p on dep.classid = 'pg_proc'::regclass and p.oid = dep.objid
        left join pg_type t on dep.classid = 'pg_type'::regclass and t.oid = dep.objid
        left join pg_collation l on dep.classid = 'pg_collation'::regclass and l.oid = dep.objid
        left join pg_class c on dep.classid = 'pg_class'::regclass and c.oid = dep.objid)
    select array_agg(w.owner), array_agg(w.name) into own_oids, own_names
      from (select distinct owner, name from obj where owner is not null
            union
            select n.nspowner, 'schema ' || quote_ident(n.nspname)
              from pg_namespace n
             where n.oid in (select nsp from obj) or n.nspname = 'public'
            union
            select d.datdba, 'the database'
              from pg_database d
             where d.datname = current_database()) w;

    select format('%s is a member of %s, which owns %s', r.rolname, pg_get_userbyid(own_oids[i]),
                  own_names[i])
      into hit
      from generate_subscripts(own_oids, 1) i
      join pg_roles r on r.oid = any (api)
     where pg_has_role(r.oid, own_oids[i], 'member')
     limit 1;
    if hit is not null then
      raise exception 'an API role may reach public through membership in an owner'
        using detail = hit;
    end if;

    -- a security definer routine runs with its owner's rights. A role reaches
    -- public if it holds a privilege on one of those relations or a column of
    -- one, or is a member of an owner above; so does a role that may run a
    -- definer, or an aggregate built on one, whose owner reaches it. Trigger
    -- functions cannot be called, the platform's superusers' definers are its
    -- own, and the two Realtime receive checks are authenticated's.
    with recursive reach(role, via) as (
      select r.oid, null::text
        from pg_roles r
       where exists (select 1 from unnest(rels) c
                      where has_table_privilege(r.oid, c, 'select, insert, update, delete, truncate, references, trigger')
                         or has_any_column_privilege(r.oid, c, 'select, insert, update, references'))
          or exists (select 1 from unnest(own_oids) o where pg_has_role(r.oid, o, 'member'))
      union
      select r.oid, format('%s may run %s, which runs as %s', r.rolname, f.oid::regprocedure,
                           pg_get_userbyid(f.proowner)) collate "default"
        from reach
        join pg_proc f on f.proowner = reach.role and f.prosecdef
        join pg_roles o on o.oid = f.proowner
        cross join pg_roles r
       where f.prorettype not in ('trigger'::regtype, 'event_trigger'::regtype)
         and not (o.rolsuper and not o.oid = any (mig))
         and not (r.rolname = 'authenticated'
                  and f.oid::regprocedure::text in ('public.ops_carry_may_join(text)',
                                                    'ops_carry_may_join(text)',
                                                    'public.ops_live_may_receive(text)',
                                                    'ops_live_may_receive(text)'))
         and (has_function_privilege(r.oid, f.oid, 'execute')
              or exists (select 1 from pg_aggregate g
                          where f.oid in (g.aggtransfn, g.aggfinalfn, g.aggcombinefn, g.aggserialfn,
                                          g.aggdeserialfn, g.aggmtransfn, g.aggminvtransfn,
                                          g.aggmfinalfn)
                            and has_function_privilege(r.oid, g.aggfnoid, 'execute'))))
    select via into hit from reach where role = any (api) and via is not null limit 1;
    if hit is not null then
      raise exception 'an API role may reach public through a security definer routine'
        using detail = hit;
    end if;

    -- the migrating role's own defaults, for every schema or for public,
    -- giving PUBLIC a new table or sequence
    select pg_get_userbyid(d.defaclrole) || ', '
           || case when d.defaclnamespace = 0 then 'every schema' else 'public' end
           || ', ' || case d.defaclobjtype when 'r' then 'tables' else 'sequences' end
      into hit
      from pg_default_acl d
      cross join lateral aclexplode(d.defaclacl) a
     where d.defaclrole = any (mig)
       and (d.defaclnamespace = 0
            or d.defaclnamespace = (select oid from pg_namespace where nspname = 'public'))
       and d.defaclobjtype in ('r', 'S')
       and a.grantee = 0
     limit 1;
    if hit is not null then
      raise exception 'an API role may reach public through the migrating role''s defaults to PUBLIC'
        using detail = hit;
    end if;

    -- every other role's defaults, but the platform's superusers', for every
    -- schema or for public, giving PUBLIC or an API role a new table or
    -- sequence
    select pg_get_userbyid(d.defaclrole) || ', '
           || case when d.defaclnamespace = 0 then 'every schema' else 'public' end
           || ', ' || case d.defaclobjtype when 'r' then 'tables' else 'sequences' end
           || ' to ' || case when a.grantee = 0 then 'PUBLIC' else pg_get_userbyid(a.grantee) end
      into hit
      from pg_default_acl d
      join pg_roles o on o.oid = d.defaclrole
      cross join lateral aclexplode(d.defaclacl) a
     where not d.defaclrole = any (mig)
       and not o.rolsuper
       and (d.defaclnamespace = 0
            or d.defaclnamespace = (select oid from pg_namespace where nspname = 'public'))
       and d.defaclobjtype in ('r', 'S')
       and (a.grantee = 0
            or exists (select 1 from unnest(api) x where pg_has_role(x, a.grantee, 'member')))
     limit 1;
    if hit is not null then
      raise exception 'an API role may reach public through another role''s defaults'
        using detail = hit;
    end if;
  end if;

  perform pg_catalog.set_config('search_path', caller_path, true);
end;
$$;
