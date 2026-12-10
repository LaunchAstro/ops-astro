-- SPDX-License-Identifier: AGPL-3.0-only
--
-- A mutable pg_init_privs row cannot bless access to a withheld catalogue.
-- PostgreSQL 17's initdb.c, system_views.sql and information_schema.sql define
-- this baseline. pg_subscription deliberately exposes named metadata columns,
-- but never its connection string. Outside views and rules cannot relay the
-- withheld sources. Reviewed built-in views retain their own filtering.
-- Statistics definitions were read in full on stock 17.10 and Supabase 17.6;
-- their complete canonical SHA256 values also match the production 17.11 read.
-- A changed definition requires review and a successor under the migration
-- replacement policy. This migration never repairs the checked state.

do $$
declare
  caller_path pg_catalog.text := pg_catalog.current_setting('search_path');
  api pg_catalog.oid[];
  mig pg_catalog.oid[];
  fixed pg_catalog.text[] := array[
    'pg_catalog.pg_authid', 'pg_catalog.pg_backend_memory_contexts',
    'pg_catalog.pg_config', 'pg_catalog.pg_file_settings',
    'pg_catalog.pg_hba_file_rules', 'pg_catalog.pg_ident_file_mappings',
    'pg_catalog.pg_largeobject', 'pg_catalog.pg_replication_origin_status',
    'pg_catalog.pg_shadow', 'pg_catalog.pg_shmem_allocations',
    'pg_catalog.pg_statistic', 'pg_catalog.pg_statistic_ext_data',
    'pg_catalog.pg_subscription', 'pg_catalog.pg_user_mapping',
    'information_schema._pg_foreign_data_wrappers', 'information_schema._pg_foreign_servers',
    'information_schema._pg_foreign_table_columns', 'information_schema._pg_foreign_tables',
    'information_schema._pg_user_mappings', 'information_schema.sql_parts',
    'information_schema.transforms'];
  subscription_metadata pg_catalog.text[] := array[
    'oid','subdbid','subskiplsn','subname','subowner','subenabled','subbinary',
    'substream','subtwophasestate','subdisableonerr','subpasswordrequired',
    'subrunasowner','subfailover','subslotname','subsynccommit','subpublications','suborigin'];
  roots pg_catalog.oid[];
  hit pg_catalog.text;
begin
  set local search_path = pg_catalog, pg_temp;
  select array_agg(oid) into api from pg_roles
   where rolname in ('anon','authenticated','service_role');
  select array_agg(oid) into mig from pg_roles where rolname in (current_user, session_user);
  if api is not null then
    if current_setting('server_version_num')::integer / 10000 <> 17 then
      raise exception 'unsafe catalogue platform state: unreviewed PostgreSQL major version';
    end if;
    select name into hit from unnest(fixed) name where to_regclass(name) is null order by name limit 1;
    if hit is not null or not exists (
      select 1 from pg_attribute where attrelid='pg_subscription'::regclass
       and attname='subconninfo' and not attisdropped) then
      raise exception 'unsafe catalogue platform state: missing baseline object';
    end if;
    select array_agg(to_regclass(name)::oid) into roots from unnest(fixed) name;

    select c.oid::regclass::text into hit
      from pg_class c
      cross join lateral (
        select coalesce(c.relacl,acldefault('r',c.relowner)) as acl, 0 as subid
        union all select acldefault('r',c.relowner), 0
        union all select t.attacl,t.attnum from pg_attribute t
          where t.attrelid=c.oid and t.attnum>0 and not t.attisdropped
        union all select i.initprivs,i.objsubid from pg_init_privs i
          where i.classoid='pg_class'::regclass and i.objoid=c.oid) l
      cross join lateral aclexplode(l.acl) a
      left join pg_attribute t on t.attrelid=c.oid and t.attnum=l.subid and not t.attisdropped
     where c.oid=any(roots)
       and (a.grantee=0 or exists(select 1 from unnest(api) r where pg_has_role(r,a.grantee,'member')))
       and not (c.oid='pg_subscription'::regclass and l.subid>0 and a.grantee=0
                and t.attname=any(subscription_metadata) and a.privilege_type='SELECT' and not a.is_grantable)
     order by c.oid::regclass::text limit 1;
    if hit is not null then
      raise exception 'unsafe catalogue platform state: withheld relation privilege' using detail=hit;
    end if;

    -- PostgreSQL omits pg_depend edges to pinned initdb objects. The stored
    -- PG17 rewrite tree still records each relation RTE's relid. Include those
    -- identities conservatively (all subscription columns) without executing
    -- or parsing user SQL. Version checking above bounds this node format.
    with recursive rewrite_refs(rule,rel,subid) as (
      select d.objid,d.refobjid,d.refobjsubid from pg_depend d
       where d.classid='pg_rewrite'::regclass and d.refclassid='pg_class'::regclass
      union
      select w.oid,(m.parts)[1]::oid,0 from pg_rewrite w
        cross join lateral regexp_matches(w.ev_action::text, ':relid ([0-9]+)', 'g') m(parts)
    ), protected(rel,subid) as (
      select r, case when r='pg_subscription'::regclass then
        (select attnum::integer from pg_attribute where attrelid=r and attname='subconninfo') else 0 end
        from unnest(roots) r
      union
      select w.ev_class,0
        from protected p join rewrite_refs d on d.rel=p.rel
         and (p.subid=0 or d.subid in (0,p.subid))
        join pg_rewrite w on d.rule=w.oid
        join pg_class c on c.oid=w.ev_class
       where c.relnamespace not in ('pg_catalog'::regnamespace,'information_schema'::regnamespace)
         and w.ev_class<>p.rel)
    select c.oid::regclass::text into hit
      from protected p join pg_class c on c.oid=p.rel
      cross join lateral (
        select coalesce(c.relacl,acldefault('r',c.relowner)) as acl
        union all select acldefault('r',c.relowner)
        union all select t.attacl from pg_attribute t where t.attrelid=c.oid and t.attnum>0 and not t.attisdropped) l
      cross join lateral aclexplode(l.acl) a
     where not c.oid=any(roots)
       and (a.grantee=0 or exists(select 1 from unnest(api) r where pg_has_role(r,a.grantee,'member')))
     order by c.oid::regclass::text limit 1;
    if hit is not null then
      raise exception 'unsafe catalogue platform state: outside relation reads a withheld source' using detail=hit;
    end if;

    if current_setting('lo_compat_privileges')::boolean or exists (
      select 1 from pg_show_all_settings() where name='lo_compat_privileges'
       and source in ('session','client','database','user','database user')) then
      raise exception 'unsafe catalogue platform state: large-object compatibility is enabled or masked';
    end if;
    if exists (
      select 1 from pg_parameter_acl p cross join lateral aclexplode(p.paracl) a
       where p.parname='lo_compat_privileges'
         and (a.grantee=0 or exists(select 1 from unnest(api) r where pg_has_role(r,a.grantee,'member')))) then
      raise exception 'unsafe catalogue platform state: API authority over large-object compatibility';
    end if;
    if exists (
      select 1 from pg_db_role_setting s
      cross join lateral unnest(s.setconfig) v
       where s.setdatabase in (0,(select oid from pg_database where datname=current_database()))
         and split_part(v,'=',1)='lo_compat_privileges'
         and (s.setrole=0 or s.setrole=any(mig)
              or (substring(v from position('=' in v)+1)::boolean and exists (
                select 1 from pg_roles r where r.oid=s.setrole
                 and (r.rolname='authenticator' or r.oid=any(api)
                      or exists(select 1 from unnest(api) x where pg_has_role(r.oid,x,'member'))))))) then
      raise exception 'unsafe catalogue platform state: stored large-object compatibility override';
    end if;

    select expected.name into hit
      from (values
        ('pg_stats','31d57439cb77838f094ca9efe5acb31c42cbbc0e9dae29bba4d30c853f04a0bb'),
        ('pg_stats_ext','b063b00f07641d95b791d8cce85e8c65c36b1fe279b80068b32dbe8518a140a6'),
        ('pg_stats_ext_exprs','020106ae6f8039041748c5631153f6cf6f9a55635338cebc3d5177c2d8beff2d')) expected(name,digest)
      left join pg_class c on c.relnamespace='pg_catalog'::regnamespace and c.relname=expected.name
     where c.oid is null or c.relkind<>'v'
        or not coalesce('security_barrier=true'=any(c.reloptions),false)
        or encode(sha256(convert_to(pg_get_viewdef(c.oid,false),'UTF8')),'hex') is distinct from expected.digest
     order by expected.name limit 1;
    if hit is not null then
      raise exception 'unsafe catalogue platform state: unreviewed statistics view' using detail=hit;
    end if;
  end if;
  perform pg_catalog.set_config('search_path',caller_path,true);
end;
$$;
