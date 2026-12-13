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
  -- Complete reviewed PG17 view definitions, identical on stock17.10 and Supabase17.6.
  reviewed_views pg_catalog.jsonb := '{
  "information_schema.administrable_role_authorizations": "fe9b108e649eadf2e7ac415d58a0a87d1eea8aef6e690fbbdb1a4ae3a3298f91",
  "information_schema.applicable_roles": "a7d898370d9b303bf8bc38014a21aabd65cd1fadb552609d44fffd597fc228e5",
  "information_schema.column_options": "402723a3e1fbc823573304fdbef686554aa9e3a1dfb143e39f1425da8e6dfc22",
  "information_schema.column_privileges": "24414b688ed7eaa6085b7b00ae69b40f76c1b8e25ea0f4aa1125cd5ecbede41b",
  "information_schema.enabled_roles": "49e207c0715ea88e92d2990bf2f2463c912b2b47d60f5c566a01d9a74595f97f",
  "information_schema.foreign_data_wrapper_options": "5ea337dadd195934db1d4e3a54bd45330879e342c986e566fc2a286f9c401db1",
  "information_schema.foreign_data_wrappers": "46a0edb99196175db443ee33664de11f5daecbc3ea1f31be46b2f5ea6d44b62e",
  "information_schema.foreign_server_options": "67a526109f1ca7b9181c16a8e4d35406576cf79c21979cfa13fb2e2de0af2952",
  "information_schema.foreign_servers": "082798ff0d90f48524fde1de36dac0db226c1a818e646c202037d0cb463bcd43",
  "information_schema.foreign_table_options": "f5b1de6c82cc4c7393c506a1d81262813cfc3d9bb3b4c2f24986b77fdc762bcc",
  "information_schema.foreign_tables": "cb492c7e873478f0a4192ee79a729aca5f889ed20fe663276fbfd9d6b85a5f4a",
  "information_schema.role_column_grants": "aafc31700f00df3632290d52b150e6c8c8fbdf206eb10e910af3612fd239fb86",
  "information_schema.role_routine_grants": "9ad731976debd499c3aac0a1368a387b8959de33f55fe0ed9a5438f0bc7e0b0e",
  "information_schema.role_table_grants": "85c88b9a1bf9469038099479679cb4eaa91f1e04cbaefd0fac1f7deb0ccf8eb4",
  "information_schema.role_udt_grants": "84514cd73155bb50fd0bd593a457b3e1166a024e55170394c54d2e7359d7769f",
  "information_schema.role_usage_grants": "fc66ad4f25c37c2faaaca21d628aca2cb70651a1d156a3b1a4986e655833c055",
  "information_schema.routine_privileges": "88f0770ade84a7dc96f45835110beacc44cfdd24f6a062b93a88dc6f8eb0b51e",
  "information_schema.schemata": "3a5fc7a2ed00b41185110152942f6d7e0b81cda407afe245767ac6c7114da2f9",
  "information_schema.table_privileges": "824b39a34844bc25c1d5270dfa0f6bb1b511940483143c1f7239ace964cd4d12",
  "information_schema.udt_privileges": "ad5945c6ca15f3f1989800b34c6fdb0fe7e8b609237af036bef745ec76159dc5",
  "information_schema.usage_privileges": "43bc707a203468cd39b917b8a93375b8bcf4f81e1ffd272910ffc85445a9cf2b",
  "information_schema.user_mapping_options": "302c78bdc686f92e5b941e53c2bc962da111c78c3eeda7c72845bbb85525d6ac",
  "information_schema.user_mappings": "f29c3bd13bfdff33762e7eb36d3e67c5b2153f796f37711490dc7ceb149b2733",
  "pg_catalog.pg_group": "84f9036b6ef292a4c83cc367a835b6c002c078dfe4aa5dcff19766f9c2991674",
  "pg_catalog.pg_policies": "691d964918f3944fb672ba3cc4605cdea3bead1af5745a2d913001fd13c85a3b",
  "pg_catalog.pg_prepared_xacts": "73e6917b4fd7ad70b2286180b9d31969eadd27098e61f0509effaa249e99dd7b",
  "pg_catalog.pg_roles": "f7e716c67216b8b377a34ace57975333073c45eabeee811a0b96af85a3d775c7",
  "pg_catalog.pg_seclabels": "0a4e6b9af908e985def6b19c0f6a7cbb70db6a24e5d219f6bd19e5d5aba5f721",
  "pg_catalog.pg_stat_activity": "17e431e33221426151a6ceb3eb2214b1abc51a7b9390d508603f233742deca28",
  "pg_catalog.pg_stat_replication": "078ac6ed77afb9140c928b53f1faeb3052bf76fad8c432a4913f8445fda9718f",
  "pg_catalog.pg_stat_subscription": "dbcba9bfe188c37eb8ff08988b875432fe2dc4adf48fbeffeddb42f7d136a24b",
  "pg_catalog.pg_stat_subscription_stats": "d714b5f82cc8b42ebcf541f143677ec9356e3544bd4bae4b580f7593bfd3b534",
  "pg_catalog.pg_stats": "31d57439cb77838f094ca9efe5acb31c42cbbc0e9dae29bba4d30c853f04a0bb",
  "pg_catalog.pg_stats_ext": "b063b00f07641d95b791d8cce85e8c65c36b1fe279b80068b32dbe8518a140a6",
  "pg_catalog.pg_stats_ext_exprs": "020106ae6f8039041748c5631153f6cf6f9a55635338cebc3d5177c2d8beff2d",
  "pg_catalog.pg_user": "dca88389957b9b46e2ec8ae859a244d2801fdc447c642b243f8f77d0f9289bb4",
  "pg_catalog.pg_user_mappings": "40d6002a8b0985c158d0cbc3037594b83bab65c28dec28ae96e3c8c1ea11c23e"
}'::jsonb;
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
    with recursive trusted_views(oid) as (
      select c.oid from jsonb_each_text(reviewed_views) b(name,digest)
        join pg_class c on c.oid=to_regclass(b.name) and c.relkind='v'
       where encode(sha256(convert_to(pg_get_viewdef(c.oid,false),'UTF8')),'hex')=b.digest
         -- PG17 pg_authid.dat pins BOOTSTRAP_SUPERUSERID=10; its name is
         -- postgres on stock and supabase_admin on the reviewed hosted image.
         and c.relowner=10
         and coalesce(c.reloptions,array[]::text[])=case
           when b.name in ('pg_catalog.pg_stats','pg_catalog.pg_stats_ext','pg_catalog.pg_stats_ext_exprs')
             then array['security_barrier=true'] else array[]::text[] end
         -- pg_get_viewdef describes only _RETURN, not added write rules.
         and (select count(*)=1 and bool_and(w.rulename='_RETURN' and w.ev_type='1'
                       and w.ev_enabled='O' and w.is_instead)
                from pg_rewrite w where w.ev_class=c.oid)
    ), rewrite_refs(rule,rel,subid) as (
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
       where not exists(select 1 from trusted_views t where t.oid=c.oid)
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
         and (a.grantee=0 or exists(select 1 from pg_roles r
              where (r.oid=any(api) or r.rolname='authenticator')
                and pg_has_role(r.oid,a.grantee,'member')))) then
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
      from (values ('pg_stats'),('pg_stats_ext'),('pg_stats_ext_exprs')) expected(name)
      left join pg_class c on c.relnamespace='pg_catalog'::regnamespace and c.relname=expected.name
     where c.oid is null or c.relkind<>'v'
        or not coalesce('security_barrier=true'=any(c.reloptions),false)
        or encode(sha256(convert_to(pg_get_viewdef(c.oid,false),'UTF8')),'hex') is distinct from (reviewed_views->>('pg_catalog.'||expected.name))
     order by expected.name limit 1;
    if hit is not null then
      raise exception 'unsafe catalogue platform state: unreviewed statistics view' using detail=hit;
    end if;
  end if;
  perform pg_catalog.set_config('search_path',caller_path,true);
end;
$$;
