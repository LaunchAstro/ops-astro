-- SPDX-License-Identifier: AGPL-3.0-only
--
-- Refuse API reach through catalogue capabilities, extension file/connection
-- routines and outside row-security policies. Carry the written-reach graph
-- forward so these grants also count when held by a callable definer's owner.
-- A policy dependency can lead through views, rules, inheritance or foreign
-- keys; the same finite relation set feeds both ACL and owner checks.
--
-- Bootstrap routines have PostgreSQL-assigned OIDs below FirstNormalObjectId
-- (16384). This is the normal installation contract, not binary-upgrade mode.
-- A new catalogue routine without initial privileges gets no PUBLIC baseline.
-- The capability list below covers every overload by name or internal entry
-- point, independently of mutable initial privileges. Relation/statistics
-- baselines are checked separately; this is the sole routine capability list.
--
-- This check changes no privileges or data. It restores search_path on success
-- and is a no-op without API roles. It is a deploy-time catalogue check, not a
-- monitor of later privileged DDL. Refusals name objects, never row contents.

do $$
declare
  caller_path pg_catalog.text := pg_catalog.current_setting('search_path');
  api pg_catalog.oid[];
  mig pg_catalog.oid[];
  rels pg_catalog.oid[];
  own_oids pg_catalog.oid[];
  unsafe_grantees pg_catalog.oid[];
  capabilities pg_catalog.text[] := array[
    'pg_read_file', 'pg_read_file_all', 'pg_read_file_all_missing', 'pg_read_file_off_len',
    'pg_read_file_off_len_missing', 'pg_read_binary_file', 'pg_read_binary_file_all',
    'pg_read_binary_file_all_missing',
    'pg_read_binary_file_off_len', 'pg_read_binary_file_off_len_missing',
    'pg_stat_file', 'pg_ls_dir', 'pg_ls_dir_1arg', 'pg_ls_dir_3arg',
    'pg_ls_logdir', 'pg_ls_waldir', 'pg_ls_archive_statusdir', 'pg_ls_tmpdir',
    'pg_ls_logicalmapdir', 'pg_ls_logicalsnapdir',
    'lo_import', 'lo_export', 'be_lo_import', 'be_lo_import_with_oid', 'be_lo_export',
    'pg_file_write', 'pg_file_rename', 'pg_file_unlink', 'pg_logdir_ls',
    'dblink_connect_u'
  ];
  route pg_catalog.text;
  hit pg_catalog.text;
begin
  set local search_path = pg_catalog, pg_temp;

  select array_agg(oid) into api
    from pg_roles where rolname in ('anon', 'authenticated', 'service_role');

  if api is not null then
    select array_agg(oid) into mig from pg_roles where rolname in (current_user, session_user);

    -- Keep one list of unsafe grantees for direct API access and owner reach.
    -- Owner ACLs on ordinary built-ins are their baseline, not new grants.
    with unsafe as (
      select p.oid as fn, a.grantee
        from pg_proc p
        left join pg_init_privs i
          on i.objoid = p.oid and i.classoid = 'pg_proc'::regclass and i.objsubid = 0
        cross join lateral aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
       where (p.pronamespace = 'pg_catalog'::regnamespace
              and ((p.oid >= 16384 and i.objoid is null)
                   or (a.grantee <> p.proowner and not exists (
                     select 1 from aclexplode(coalesce(i.initprivs, acldefault('f', p.proowner))) b
                      where b.grantee = a.grantee and b.privilege_type = a.privilege_type))))
          or ((p.proname = any (capabilities) or p.prosrc = any (capabilities))
              and (p.pronamespace = 'pg_catalog'::regnamespace or exists (
                select 1 from pg_depend d
                 where d.classid = 'pg_proc'::regclass and d.objid = p.oid
                   and d.refclassid = 'pg_extension'::regclass and d.deptype = 'e'))))
    select array_agg(distinct grantee),
           min(format('%s to %s', fn::regprocedure,
                      case when grantee = 0 then 'PUBLIC' else pg_get_userbyid(grantee) end))
             filter (where grantee = 0 or exists (
               select 1 from unnest(api) x where pg_has_role(x, grantee, 'member')))
      into unsafe_grantees, hit from unsafe;
    if hit is not null then
      raise exception 'an API role may reach public through a catalogue or extension routine capability'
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
          select p.polrelid
            from pg_depend d join pg_policy p on p.oid = d.objid
           where d.classid = 'pg_policy'::regclass
             and d.refclassid = 'pg_class'::regclass and d.refobjid = linked.oid
          union all
          select k.confrelid from pg_constraint k where k.contype = 'f' and k.conrelid = linked.oid
          union all
          select k.conrelid from pg_constraint k where k.contype = 'f' and k.confrelid = linked.oid
          union all
          select i.inhparent from pg_inherits i where i.inhrelid = linked.oid) l)
    select array_agg(oid) into rels from linked;

    -- Policies are now in the relation closure. Check all reached ACLs,
    -- including columns and ownership with the owner's own grant revoked.
    select format('%s %s on %s', case when a.grantee = 0 then 'PUBLIC'
                                     else pg_get_userbyid(a.grantee) end,
                  a.privilege_type, c.oid::regclass)
      into hit
      from pg_class c
      cross join lateral (
        select coalesce(c.relacl, acldefault('r', c.relowner)) as acl
        union all select acldefault('r', c.relowner)
        union all select t.attacl from pg_attribute t
                   where t.attrelid = c.oid and t.attnum > 0 and not t.attisdropped) l
      cross join lateral aclexplode(l.acl) a
     where c.oid = any (rels)
       and (a.grantee = 0 or exists (
         select 1 from unnest(api) x where pg_has_role(x, a.grantee, 'member')))
     order by c.oid, a.grantee, a.privilege_type
     limit 1;
    if hit is not null then
      raise exception 'an API role may reach public through a relation or row security policy'
        using detail = hit;
    end if;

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
    -- A view changes the identity used to access its base relations unless it
    -- is security_invoker. Keep that identity through nested views, policy
    -- subqueries and inheritance. Policy invoker functions can hide reads in
    -- string bodies, so executing one counts as running with that identity.
    accesses(role, rel, runas) as (
      select r.oid, c.oid, r.oid
        from pg_class c
        cross join lateral (
          select coalesce(c.relacl, acldefault('r', c.relowner)) as acl
          union all select acldefault('r', c.relowner)
          union all select t.attacl from pg_attribute t
                     where t.attrelid = c.oid and t.attnum > 0 and not t.attisdropped) l
        cross join lateral aclexplode(l.acl) a
        join pg_roles r on not r.rolsuper
          and (a.grantee = 0 or pg_has_role(r.oid, a.grantee, 'member'))
       where c.relkind in ('r', 'p', 'v', 'm', 'f')
         and a.privilege_type in ('SELECT', 'INSERT', 'UPDATE', 'DELETE')
         and c.relnamespace not in ('pg_catalog'::regnamespace, 'information_schema'::regnamespace)
      union
      select x.role, d.rel,
             case when c.relkind = 'v'
                        and not coalesce('security_invoker=true' = any (c.reloptions), false)
                  then c.relowner else x.runas end
        from accesses x join pg_class c on c.oid = x.rel
        cross join lateral (
          select d.refobjid as rel
            from pg_rewrite w join pg_depend d
              on d.classid = 'pg_rewrite'::regclass and d.objid = w.oid
           where w.ev_class = x.rel and d.refclassid = 'pg_class'::regclass
             and d.refobjid <> x.rel
          union all
          select d.refobjid
            from pg_policy p join pg_depend d
              on d.classid = 'pg_policy'::regclass and d.objid = p.oid
           where p.polrelid = x.rel and d.refclassid = 'pg_class'::regclass
             and d.refobjid <> x.rel
          union all
          select i.inhrelid from pg_inherits i where i.inhparent = x.rel) d),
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
      select x.role, null::oid, x.runas, x.rel::regclass::text, 'policy'
        from accesses x join pg_roles o on o.oid = x.runas
       where not (o.rolsuper and not o.oid = any (mig))
         and exists (
           select 1 from pg_policy p
            where p.polrelid = x.rel
              and (exists (
                select 1 from pg_depend d
                 where d.classid = 'pg_policy'::regclass and d.objid = p.oid
                   and d.refclassid in ('pg_proc'::regclass, 'pg_operator'::regclass, 'pg_type'::regclass))
                -- Dependencies on pinned built-ins are not recorded. A policy
                -- run as a capability-bearing role cannot be proved safe by
                -- the absence of a pg_depend row for its routine calls.
                or exists (select 1 from unnest(unsafe_grantees) g
                            where g = 0 or pg_has_role(x.runas, g, 'member'))
                or exists (select 1 from pg_roles s
                            where (s.rolsuper or s.rolreplication
                                   or s.rolname in ('pg_read_all_data', 'pg_write_all_data', 'pg_maintain',
                                                    'pg_execute_server_program', 'pg_read_server_files',
                                                    'pg_write_server_files', 'pg_monitor', 'pg_read_all_stats'))
                              and pg_has_role(x.runas, s.oid, 'member'))))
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
          or exists (select 1 from unnest(unsafe_grantees) g
                      where g = 0 or pg_has_role(r.oid, g, 'member'))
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
                         when 'policy' then 'a row security policy routine, run as a view owner'
                         when 'cascade' then 'a foreign-key cascade run as its table''s owner'
                         when 'analyze' then 'a routine autovacuum''s ANALYZE runs as its table''s owner'
                         else 'MAINTAIN on a relation, run as its owner' end,
           case runs.how when 'definer'
                then format('%s may run %s, which runs as %s', r.rolname, runs.fn::regprocedure,
                            pg_get_userbyid(runs.owner))
                when 'policy'
                then format('%s accesses %s with policy routines running as %s', r.rolname,
                            runs.via, pg_get_userbyid(runs.owner))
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
