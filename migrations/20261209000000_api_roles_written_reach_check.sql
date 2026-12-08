-- SPDX-License-Identifier: AGPL-3.0-only
--
-- #2696 and #2701: refuse reach into `public` that goes around
-- 20261208220000's check, found by the second race on it.
--
--   - #2696: an API role writes tables it holds no grant on. Inserting into a
--     partitioned table writes a partition; updating or deleting through a
--     parent writes its inheritance children; writing a view writes its base
--     table, and a rule's action writes its target; a foreign key that
--     cascades, sets null or sets a default writes the referencing table, and
--     does it as that table's owner, so whatever runs there (a trigger or its
--     condition, a default, a check, a domain's check or default, a rule, even
--     a `pg_catalog` routine that runs a query) runs with the owner's rights.
--     20261208220000 counts a trigger only on a table the role holds a grant
--     on, and an owner holds its table whatever its grants say.
--   - #2696: MAINTAIN lets a role run REINDEX, ANALYZE, CLUSTER, VACUUM FULL
--     and REFRESH MATERIALIZED VIEW, which run the relation's index and
--     query routines as its owner (a routine falsely marked immutable can do
--     anything there); 20261208220000 does not count MAINTAIN as reach. On
--     PostgreSQL 17, GRANT ALL includes MAINTAIN, and a hosted project's
--     storage service grants ALL on its own tables to the API roles.
--   - #2701: a grant on a `pg_catalog` routine such as `pg_read_binary_file`
--     reads any table's data file on disk, whatever the grants on the table.
--
-- This block refuses, where an API role exists:
--   - a grant on a `pg_catalog` routine to an API role or a role one is a
--     member of, or to PUBLIC where the server did not start with one
--     (`pg_init_privs`, else the default);
--   - a security definer routine an API role may run whose owner reaches
--     `public`, as 20261208220000 does, with two changes: what a role writes
--     grows through partitions, inheritance children, views' base tables,
--     rules' targets and cascading foreign keys, to any depth, and a trigger
--     on any of them counts; and MAINTAIN on a checked relation counts as
--     reach;
--   - a foreign-key cascade from what an API role writes, which writes a
--     table as an owner who reaches `public`, whatever that table runs;
--   - MAINTAIN for PUBLIC, an API role or a role one is a member of, on a
--     relation whose owner, or a partition's (REINDEX rebuilds each as its
--     owner), reaches `public`, whatever that relation runs;
--   - an expression or partial index, expression statistics or a range
--     column's subtype difference (through any domains) outside
--     `pg_catalog`, on a table an API role writes, which autovacuum's
--     ANALYZE runs as the table's owner, where that owner reaches `public`.
-- A role reaches `public` as 20261208220000 reads it, and also through a
-- membership it can't inherit (SET or ADMIN only) in a role granted a
-- checked relation: it may set that role, or grant itself one it can.
-- The relations it checks, the owners that reach `public` and who may run a
-- definer are read as 20261208220000 reads them. Its other checks ran at their
-- own place and are not repeated here.
--
-- Like 20261208220000 it changes nothing, reads the catalogue with
-- `search_path` set to `pg_catalog, pg_temp` and puts the caller's back when
-- it passes, leaves the hosted platform's superusers' definers and tables
-- alone, and reads nothing where no API role exists (plain Postgres and the
-- self-hosted server). It fails on the first route it finds, naming the route
-- in its message and the object or role in its detail, and the deploy stops
-- with nothing applied.
--
-- `tests/tenancy/hosted-api-role-written-reach.test.ts` plants each route.

do $$
declare
  caller_path pg_catalog.text := pg_catalog.current_setting('search_path');
  api pg_catalog.oid[];
  mig pg_catalog.oid[];
  rels pg_catalog.oid[];
  own_oids pg_catalog.oid[];
  route pg_catalog.text;
  hit pg_catalog.text;
begin
  set local search_path = pg_catalog, pg_temp;

  select array_agg(oid) into api
    from pg_roles where rolname in ('anon', 'authenticated', 'service_role');

  if api is not null then
    select array_agg(oid) into mig from pg_roles where rolname in (current_user, session_user);

    -- a pg_catalog routine granted to an API role, or to PUBLIC where the
    -- server started without that grant
    select p.oid::regprocedure::text || ' to '
           || case when a.grantee = 0 then 'PUBLIC' else pg_get_userbyid(a.grantee) end
      into hit
      from pg_proc p
      left join pg_init_privs i
        on i.objoid = p.oid and i.classoid = 'pg_proc'::regclass and i.objsubid = 0
      cross join lateral aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
     where p.pronamespace = 'pg_catalog'::regnamespace
       and case when a.grantee = 0
                then not exists (select 1
                                   from aclexplode(coalesce(i.initprivs, acldefault('f', p.proowner))) b
                                  where b.grantee = 0 and b.privilege_type = a.privilege_type)
                else exists (select 1 from unnest(api) x where pg_has_role(x, a.grantee, 'member'))
           end
     limit 1;
    if hit is not null then
      raise exception 'an API role may reach public through a pg_catalog routine the server withholds'
        using detail = hit;
    end if;

    -- the relations 20261208220000 checks: public's, every partition or
    -- child of one and every relation one inherits from, then, to any depth,
    -- every view, materialized view or table whose rule reads or writes one,
    -- every table a foreign key ties to one and every table one inherits
    -- from; and every materialized view and foreign table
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

    -- the owners 20261208220000 reads as reaching public: of those relations
    -- and their schemas, of a public routine, of schema public, of the
    -- database, and of every routine, type, collation, relation, operator or
    -- operator class those relations, their columns, defaults, constraints,
    -- triggers, policies, rules and indexes depend on (through a type's
    -- columns and constraints and an operator family's members, to any
    -- depth), and of those objects' schemas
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
    select array_agg(w.owner) into own_oids
      from (select distinct owner, name from obj where owner is not null
            union
            select n.nspowner, 'schema ' || quote_ident(n.nspname)
              from pg_namespace n
             where n.oid in (select nsp from obj) or n.nspname = 'public'
            union
            select d.datdba, 'the database'
              from pg_database d
             where d.datname = current_database()) w;

    -- What a role writes: a table, view or foreign table it, PUBLIC or a role
    -- it is a member of may insert into, update, delete from or truncate, or
    -- a column of one, or owns (an owner may grant itself back what it
    -- revoked), then, to any depth, every partition or inheritance
    -- child of one, every relation a rule on one (a view's included) reads or
    -- writes, and every table a foreign key that cascades, sets null or sets a
    -- default on one writes. A cascade writes as the referencing table's
    -- owner, which is what runs there and below it. A superuser reaches public
    -- already and is left out.
    with recursive writes(role, rel, runas) as (
      select r.oid, c.oid, null::oid
        from pg_class c
        cross join lateral (
          select coalesce(c.relacl, acldefault('r', c.relowner)) as acl
          union all
          select acldefault('r', c.relowner)
          union all
          select t.attacl from pg_attribute t
           where t.attrelid = c.oid and t.attnum > 0 and not t.attisdropped) l
        cross join lateral aclexplode(l.acl) a
        join pg_roles r on not r.rolsuper and (a.grantee = 0 or pg_has_role(r.oid, a.grantee, 'member'))
       where c.relkind in ('r', 'p', 'v', 'f')
         and a.privilege_type in ('INSERT', 'UPDATE', 'DELETE', 'TRUNCATE')
      union
      select w.role, s.rel, s.runas
        from writes w
        cross join lateral (
          select i.inhrelid as rel, w.runas from pg_inherits i where i.inhparent = w.rel
          union all
          select d.refobjid, w.runas
            from pg_rewrite x
            join pg_depend d on d.classid = 'pg_rewrite'::regclass and d.objid = x.oid
           where x.ev_class = w.rel and d.refclassid = 'pg_class'::regclass and d.refobjid <> w.rel
          union all
          select k.conrelid, c.relowner
            from pg_constraint k join pg_class c on c.oid = k.conrelid
           where k.contype = 'f' and k.confrelid = w.rel
             and (k.confdeltype in ('c', 'n', 'd') or k.confupdtype in ('c', 'n', 'd'))) s),
    -- A security definer routine runs with its owner's rights. A role may
    -- run a routine PUBLIC, it or a role it is a member of is granted (every
    -- grant on one is EXECUTE; a set role runs what it holds), or an
    -- aggregate built on it; a trigger's routine, where it writes the
    -- trigger's table as above; and, as Postgres checks no grant there, an
    -- event trigger's routine and an operator class's, range type's,
    -- operator's or type's support routine, and a type's input, output,
    -- receive or send routine. A cascade runs whatever the table it writes
    -- runs as that table's owner, so a role that sets one off runs as that
    -- owner; so does a role that may maintain a relation, and one that
    -- writes a table whose index or statistics expressions autovacuum runs
    -- as its owner. The platform's superusers' definers and tables are its own, and
    -- the two Realtime receive checks are authenticated's, so a role that may
    -- become authenticated (Storage does, through authenticator) gains nothing
    -- by running them.
    runs(role, fn, owner, via, how) as (
      select r.oid, f.oid, f.proowner, null::text, 'definer'
        from pg_proc f
        join pg_roles o on o.oid = f.proowner
        cross join pg_roles r
       where f.prosecdef
         and not (o.rolsuper and not o.oid = any (mig))
         and not (exists (select 1 from pg_roles a
                           where a.rolname = 'authenticated' and pg_has_role(r.oid, a.oid, 'member'))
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
                                from pg_trigger t join writes w on w.rel = t.tgrelid
                               where t.tgfoid = f.oid and w.role = r.oid))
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
                           union all select p.typsubscript from pg_type p))
      union
      select w.role, null::oid, w.runas, w.rel::regclass::text, 'cascade'
        from writes w join pg_roles o on o.oid = w.runas
       where not (o.rolsuper and not o.oid = any (mig))
      union
      select r.oid, null::oid, k.relowner, k.oid::regclass::text, 'maintain'
        from pg_class c
        cross join lateral aclexplode(c.relacl) a
        join pg_roles r on not r.rolsuper and (a.grantee = 0 or pg_has_role(r.oid, a.grantee, 'member'))
        cross join lateral (select c.oid union select t.relid from pg_partition_tree(c.oid) t) d
        join pg_class k on k.oid = d.oid
        join pg_roles o on o.oid = k.relowner
       where a.privilege_type = 'MAINTAIN'
         and not (o.rolsuper and not o.oid = any (mig))
      union
      select w.role, null::oid, c.relowner, c.oid::regclass::text, 'analyze'
        from writes w
        join pg_class c on c.oid = w.rel
        join pg_roles o on o.oid = c.relowner
       where not (o.rolsuper and not o.oid = any (mig))
         and (exists (select 1 from pg_index i
                       where i.indrelid = c.oid and (i.indexprs is not null or i.indpred is not null))
              or exists (select 1 from pg_statistic_ext x
                          where x.stxrelid = c.oid and x.stxexprs is not null)
              or exists (select 1
                           from pg_attribute t
                           cross join lateral (
                             with recursive b(typ) as (
                               select t.atttypid
                               union
                               select y.typbasetype from b join pg_type y on y.oid = b.typ
                                where y.typbasetype <> 0)
                             select typ from b) y
                           join pg_range g on y.typ in (g.rngtypid, g.rngmultitypid)
                           join pg_proc d on d.oid = g.rngsubdiff
                          where t.attrelid = c.oid and t.attnum > 0 and not t.attisdropped
                            and d.pronamespace <> 'pg_catalog'::regnamespace))),
    -- A role reaches public if it holds a privilege on one of those
    -- relations or a column of one (on a sequence, usage too; MAINTAIN
    -- included), or is a member, of any kind, of a role granted one, or a
    -- member of an owner above or of a role that reaches
    -- past the grants (a superuser, REPLICATION, a predefined role); so does
    -- a role that may run a routine, set off a cascade or maintain a
    -- relation that runs as a role that reaches it.
    reach(role) as (
      select r.oid
        from pg_roles r
       where exists (select 1 from unnest(rels) c
                       join pg_class k on k.oid = c
                      where has_table_privilege(r.oid, c, 'select, insert, update, delete, truncate, references, trigger, maintain')
                         or has_any_column_privilege(r.oid, c, 'select, insert, update, references')
                         or case when k.relkind = 'S'
                                 then has_sequence_privilege(r.oid, c, 'usage, select, update')
                                 else false end)
          or exists (select 1 from unnest(rels) c
                       join pg_class k on k.oid = c
                       cross join lateral (
                         select k.relacl as acl
                         union all
                         select t.attacl from pg_attribute t
                          where t.attrelid = k.oid and t.attnum > 0 and not t.attisdropped) l
                       cross join lateral aclexplode(l.acl) a
                      where a.grantee <> 0 and pg_has_role(r.oid, a.grantee, 'member'))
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
    select case runs.how when 'definer' then 'a security definer routine'
                         when 'cascade' then 'a foreign-key cascade run as its table''s owner'
                         when 'analyze' then 'a routine autovacuum''s ANALYZE runs as its table''s owner'
                         else 'MAINTAIN on a relation, run as its owner' end,
           case runs.how when 'definer'
                then format('%s may run %s, which runs as %s', r.rolname, runs.fn::regprocedure,
                            pg_get_userbyid(runs.owner))
                when 'cascade'
                then format('%s writes %s by a cascade, as %s', r.rolname, runs.via,
                            pg_get_userbyid(runs.owner))
                when 'analyze'
                then format('%s writes %s, which autovacuum analyzes as %s', r.rolname, runs.via,
                            pg_get_userbyid(runs.owner))
                else format('%s may maintain %s, as %s', r.rolname, runs.via,
                            pg_get_userbyid(runs.owner)) end
      into route, hit
      from runs join pg_roles r on r.oid = runs.role
     where runs.role = any (api) and runs.owner in (select role from reach)
     order by runs.how = 'definer' desc, runs.how
     limit 1;
    if hit is not null then
      raise exception 'an API role may reach public through %', route
        using detail = hit;
    end if;
  end if;

  perform pg_catalog.set_config('search_path', caller_path, true);
end;
$$;
