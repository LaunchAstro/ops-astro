-- supersedes: 20261208220000
-- SPDX-License-Identifier: AGPL-3.0-only
--
-- #3893: judge the owner-run routines Supabase Storage added on 25 December
-- 2026 (its migrations 74 to 83), so the check that refused them passes.
--
-- A copy of 20261208220000's check with its Storage pins changed and nothing
-- else. Read that file for what it refuses; `docs/local/DATA.md` says how a
-- provider change is reviewed. It changes nothing in the provider's schema.
-- 20261222130500 does the same for 20261221045330's check.
--
-- The routines, read in Supabase Storage's public source:
--   - `protect_active_lifecycle_states()`, `wake_lifecycle_state()` and
--     `reconcile_lifecycle_state(text, boolean)` are new and run as their
--     owner. The first two only fire as triggers on `storage.buckets`, the
--     third is granted to `service_role` alone. The second calls the third.
--     Beyond that they read that table, read and write
--     `storage.bucket_lifecycle_states`, name nothing else outside
--     `pg_catalog`, and return no row to the caller.
--
-- Each is pinned by signature, owner and body (the md5 of `prosrc`), and they
-- pass together or not at all. A version of Storage without them has nothing
-- to check. Any other body, overload or definer is refused, as before.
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
    -- then every relation any of those inherits from, then, to any depth,
    -- every view, materialized view or table whose rule reads or writes one
    -- of them, every table a foreign key ties to one either way (a cascade
    -- changes public's rows, a reference shows which keys it holds) and
    -- every table one inherits from (a parent shows its children's rows); every
    -- materialized view and every foreign table counts too, since one built
    -- on a routine copies rows no dependency names, and a foreign server may
    -- be this database, read with a login a user mapping keeps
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
    linked(oid) as (
      select oid from up
      union all
      select c.oid from pg_class c where c.relkind in ('m', 'f')
      union
      select l.oid
        from linked
        cross join lateral (
          select w.ev_class as oid
            from pg_depend d join pg_rewrite w on w.oid = d.objid
           where d.refclassid = 'pg_class'::regclass and d.refobjid = linked.oid
             and d.classid = 'pg_rewrite'::regclass
          union all
          select k.confrelid from pg_constraint k where k.contype = 'f' and k.conrelid = linked.oid
          union all
          select k.conrelid from pg_constraint k where k.contype = 'f' and k.confrelid = linked.oid
          union all
          select i.inhparent from pg_inherits i where i.inhrelid = linked.oid) l)
    select array_agg(oid) into rels from linked;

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
    -- public, of the database, and of every routine, type, collation,
    -- relation, operator or operator class those relations, their columns,
    -- defaults, constraints, triggers, policies, rules and indexes depend on
    -- (through a type's columns and constraints and an operator family's
    -- members, to any depth), and of those objects' schemas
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
       where d.refclassid in ('pg_proc'::regclass, 'pg_type'::regclass, 'pg_collation'::regclass,
                              'pg_class'::regclass, 'pg_operator'::regclass, 'pg_opclass'::regclass,
                              'pg_opfamily'::regclass)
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
           where dep.classid = 'pg_type'::regclass and k.contypid = dep.objid
          union all
          select 'pg_amproc'::regclass::oid, a.oid
            from pg_amproc a
           where dep.classid = 'pg_opfamily'::regclass and a.amprocfamily = dep.objid
          union all
          select 'pg_amop'::regclass::oid, a.oid
            from pg_amop a
           where dep.classid = 'pg_opfamily'::regclass and a.amopfamily = dep.objid) s
        join pg_depend d on d.classid = s.classid and d.objid = s.objid
       where d.refclassid in ('pg_proc'::regclass, 'pg_type'::regclass, 'pg_collation'::regclass,
                              'pg_class'::regclass, 'pg_operator'::regclass, 'pg_opclass'::regclass,
                              'pg_opfamily'::regclass)),
    obj(owner, name, nsp) as (
      select c.relowner, c.oid::regclass::text, c.relnamespace
        from pg_class c where c.oid = any (rels)
      union all
      select p.proowner, p.oid::regprocedure::text, p.pronamespace
        from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where n.nspname = 'public'
      union all
      select coalesce(p.proowner, t.typowner, l.collowner, c.relowner, o.oprowner, k.opcowner,
                      f.opfowner),
             pg_describe_object(dep.classid, dep.objid, 0),
             coalesce(p.pronamespace, t.typnamespace, l.collnamespace, c.relnamespace,
                      o.oprnamespace, k.opcnamespace, f.opfnamespace)
        from dep
        left join pg_proc p on dep.classid = 'pg_proc'::regclass and p.oid = dep.objid
        left join pg_type t on dep.classid = 'pg_type'::regclass and t.oid = dep.objid
        left join pg_collation l on dep.classid = 'pg_collation'::regclass and l.oid = dep.objid
        left join pg_class c on dep.classid = 'pg_class'::regclass and c.oid = dep.objid
        left join pg_operator o on dep.classid = 'pg_operator'::regclass and o.oid = dep.objid
        left join pg_opclass k on dep.classid = 'pg_opclass'::regclass and k.oid = dep.objid
        left join pg_opfamily f on dep.classid = 'pg_opfamily'::regclass and f.oid = dep.objid)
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

    -- An API role may be a member of none of those owners, nor of the owner
    -- of anything else in the database: a routine's body names what it calls
    -- in text no dependency records, so the owner of whatever it calls may
    -- change what public's routines run.
    select format('%s is a member of %s, which owns %s', r.rolname, pg_get_userbyid(w.owner), w.name)
      into hit
      from (select own_oids[i] as owner, own_names[i] as name
              from generate_subscripts(own_oids, 1) i
            union all
            select s.refobjid, pg_describe_object(s.classid, s.objid, s.objsubid)
              from pg_shdepend s
             where s.deptype = 'o'
               and s.dbid = (select oid from pg_database where datname = current_database())) w
      join pg_roles r on r.oid = any (api)
     where pg_has_role(r.oid, w.owner, 'member')
     limit 1;
    if hit is not null then
      raise exception 'an API role may reach public through membership in an owner'
        using detail = hit;
    end if;

    -- CREATE on a schema or the database, for PUBLIC or an API role: its own
    -- routines, operators and schemas then sit where public's routines look
    -- for theirs
    select coalesce('schema ' || o.name, 'the database') || ' to '
           || case when a.grantee = 0 then 'PUBLIC' else pg_get_userbyid(a.grantee) end
      into hit
      from (select quote_ident(n.nspname) as name, coalesce(n.nspacl, acldefault('n', n.nspowner)) as acl
              from pg_namespace n
            union all
            select null, coalesce(d.datacl, acldefault('d', d.datdba))
              from pg_database d
             where d.datname = current_database()) o
      cross join lateral aclexplode(o.acl) a
     where a.privilege_type = 'CREATE'
       and (a.grantee = 0
            or exists (select 1 from unnest(api) x where pg_has_role(x, a.grantee, 'member')))
     limit 1;
    if hit is not null then
      raise exception 'an API role may reach public through CREATE on a schema or the database'
        using detail = hit;
    end if;

    -- a security definer routine runs with its owner's rights. A role reaches
    -- public if it holds a privilege on one of those relations or a column of
    -- one (on a sequence, usage too), or is a member of an owner above or of a role that reaches past the
    -- grants (a superuser, REPLICATION, a predefined role above); so does a
    -- role that may run a definer whose owner reaches it. A role may run a
    -- routine PUBLIC, it or a role it is a member of is granted (every grant
    -- on one is EXECUTE; a set role runs what it holds), or an aggregate built
    -- on it; a trigger's routine, where it may insert, update, delete or
    -- truncate the trigger's table or a column of it; and, as Postgres checks
    -- no grant there, an event trigger's routine and an operator class's,
    -- range type's, operator's or type's support routine, and a type's input,
    -- output, receive or send routine. The platform's
    -- superusers' definers are its own, and the two Realtime receive checks
    -- are authenticated's.
    -- #3893: three definers of Supabase Storage's are left out, each only as
    -- reviewed: its signature, owner, language, result, search_path and body;
    -- run by neither PUBLIC, anon nor authenticated but as a trigger on
    -- storage.buckets; the two tables its body names Storage's own ordinary
    -- ones, tied to nothing in public, with no rule, and no trigger on the one
    -- it writes; and the migrating role no member of their owner. All three or
    -- none: one calls another, so an unread body in one is unread code in the other.
    with recursive reviewed(fn) as (
      select f.oid
        from pg_proc f
        join pg_namespace n on n.oid = f.pronamespace and n.nspname = 'storage'
        join pg_language g on g.oid = f.prolang and g.lanname = 'plpgsql'
        join (values
          ('storage.protect_active_lifecycle_states()', 'trigger',
           'ce85f784575599c82dbd0e279c552124'),
          ('storage.reconcile_lifecycle_state(text,boolean)', 'void',
           '568b64543cf9c6705d3ed7c41b63150d'),
          ('storage.wake_lifecycle_state()', 'trigger',
           '1fcec20f577b1adcedc870f7d8679e74')) k(signature, returns, body)
          on k.signature = format('%s.%s(%s)', n.nspname, f.proname,
                                  replace(oidvectortypes(f.proargtypes), ', ', ','))
         and f.prorettype = k.returns::regtype
         and md5(f.prosrc) = k.body
       where pg_get_userbyid(f.proowner) = 'supabase_storage_admin'
         and f.prosecdef and f.prokind = 'f' and not f.proretset
         and f.proconfig = array['search_path=pg_catalog']
         and not exists (select 1 from unnest(mig) m(x) where pg_has_role(m.x, f.proowner, 'member'))
         and not exists (select 1
                           from aclexplode(coalesce(f.proacl, acldefault('f', f.proowner))) a
                          where a.grantee = 0
                             or exists (select 1 from pg_roles r
                                         where r.rolname in ('anon', 'authenticated')
                                           and pg_has_role(r.oid, a.grantee, 'member')))
         and not exists (select 1
                           from pg_trigger t join pg_class c on c.oid = t.tgrelid
                          where (t.tgfoid = f.oid
                                 and not (c.relnamespace = n.oid and c.relname = 'buckets'))
                             or (not t.tgisinternal
                                 and c.relnamespace = n.oid and c.relname = 'bucket_lifecycle_states'))
         and 2 = (select count(*) from pg_class c
                   where c.relnamespace = n.oid
                     and c.relname in ('buckets', 'bucket_lifecycle_states')
                     and c.relkind = 'r' and c.relowner = f.proowner
                     and not c.relhasrules and not c.oid = any (rels))),
    runs(role, fn, owner) as (
      select r.oid, f.oid, f.proowner
        from pg_proc f
        join pg_roles o on o.oid = f.proowner
        cross join pg_roles r
       where f.prosecdef
         and not (f.oid in (select fn from reviewed) and 3 = (select count(*) from reviewed))
         and not (o.rolsuper and not o.oid = any (mig))
         and not (r.rolname = 'authenticated'
                  and f.oid::regprocedure::text in ('public.ops_carry_may_join(text)',
                                                    'ops_carry_may_join(text)',
                                                    'public.ops_live_may_receive(text)',
                                                    'ops_live_may_receive(text)'))
         and ((f.prorettype not in ('trigger'::regtype, 'event_trigger'::regtype)
               and exists (select 1 from aclexplode(coalesce(f.proacl, acldefault('f', f.proowner))) a
                            where a.grantee = 0 or pg_has_role(r.oid, a.grantee, 'member')))
              or exists (select 1
                           from pg_aggregate g
                           join pg_proc x on x.oid = g.aggfnoid
                           cross join lateral aclexplode(coalesce(x.proacl, acldefault('f', x.proowner))) a
                          where f.oid in (g.aggtransfn, g.aggfinalfn, g.aggcombinefn, g.aggserialfn,
                                          g.aggdeserialfn, g.aggmtransfn, g.aggminvtransfn,
                                          g.aggmfinalfn)
                            and (a.grantee = 0 or pg_has_role(r.oid, a.grantee, 'member')))
              or (f.prorettype = 'trigger'::regtype
                  and exists (select 1
                                from pg_trigger t
                                join pg_class c on c.oid = t.tgrelid
                                cross join lateral (
                                  select coalesce(c.relacl, acldefault('r', c.relowner)) as acl
                                  union all
                                  select t2.attacl from pg_attribute t2
                                   where t2.attrelid = c.oid and t2.attnum > 0 and not t2.attisdropped) l
                                cross join lateral aclexplode(l.acl) a
                               where t.tgfoid = f.oid
                                 and a.privilege_type in ('INSERT', 'UPDATE', 'DELETE', 'TRUNCATE')
                                 and (a.grantee = 0 or pg_has_role(r.oid, a.grantee, 'member'))))
              or f.oid in (select e.evtfoid from pg_event_trigger e
                           union all select p.amproc from pg_amproc p
                           union all select g.rngsubdiff from pg_range g
                           union all select g.rngcanonical from pg_range g
                           union all select p.oprrest from pg_operator p
                           union all select p.oprjoin from pg_operator p
                           union all select p.typinput from pg_type p
                           union all select p.typoutput from pg_type p
                           union all select p.typreceive from pg_type p
                           union all select p.typsend from pg_type p
                           union all select p.typmodin from pg_type p
                           union all select p.typmodout from pg_type p
                           union all select p.typanalyze from pg_type p
                           union all select p.typsubscript from pg_type p))),
    reach(role) as (
      select r.oid
        from pg_roles r
       where exists (select 1 from unnest(rels) c
                       join pg_class k on k.oid = c
                      where has_table_privilege(r.oid, c, 'select, insert, update, delete, truncate, references, trigger')
                         or has_any_column_privilege(r.oid, c, 'select, insert, update, references')
                         or case when k.relkind = 'S'
                                 then has_sequence_privilege(r.oid, c, 'usage, select, update')
                                 else false end)
          or exists (select 1 from unnest(own_oids) o where pg_has_role(r.oid, o, 'member'))
          or exists (select 1 from pg_roles s
                      where (s.rolsuper or s.rolreplication
                             or s.rolname in ('pg_read_all_data', 'pg_write_all_data', 'pg_maintain',
                                              'pg_execute_server_program', 'pg_read_server_files',
                                              'pg_write_server_files', 'pg_monitor',
                                              'pg_read_all_stats'))
                        and pg_has_role(r.oid, s.oid, 'member'))
      union
      select runs.role from runs join reach on reach.role = runs.owner)
    select format('%s may run %s, which runs as %s', r.rolname, runs.fn::regprocedure,
                  pg_get_userbyid(runs.owner))
      into hit
      from runs join pg_roles r on r.oid = runs.role
     where runs.role = any (api) and runs.owner in (select role from reach)
     limit 1;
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
