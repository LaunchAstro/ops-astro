-- supersedes: 20261208220000
-- supersedes: 20261221045330
-- SPDX-License-Identifier: AGPL-3.0-only
--
-- #3893: judge the routines Supabase Storage added or changed on 25 December
-- 2026 (its migrations 74 to 83), so the two checks that refused them pass.
--
-- Two copies of applied checks, each with its Storage pins changed and nothing
-- else: 20261221045330's (first below) and 20261208220000's (second). Read
-- those files for what each refuses; `docs/local/DATA.md` says how a provider
-- change is reviewed. It changes nothing in the provider's schema.
--
-- The routines, read in Supabase Storage's public source:
--   - `enforce_versioning_status_transition()` is new: an invoker trigger on
--     `storage.buckets` that refuses some status changes.
--   - `enforce_bucket_lifecycle_service_role()`, `extension(text)`,
--     `filename(text)` and `foldername(text)` have new bodies: an invoker
--     trigger that refuses, and three functions of their argument alone.
--   - `protect_active_lifecycle_states()`, `wake_lifecycle_state()` and
--     `reconcile_lifecycle_state(text, boolean)` are new and run as their
--     owner. The first two only fire as triggers on `storage.buckets`, the
--     third is granted to `service_role` alone. The second calls the third.
--     Beyond that they read that table, read and write
--     `storage.bucket_lifecycle_states`, name nothing else outside
--     `pg_catalog`, and return no row to the caller. They pass together or
--     not at all.
-- `delete_lifecycle_objects(uuid[])` is new too, runs as its caller and is
-- granted to `service_role` alone: neither check counts it.
--
-- Each of the eight is pinned by signature, owner and body (the md5 of
-- `prosrc`). The four changed ones pass with either reviewed body, the one of
-- Storage's migration 73 or of 83: the body tells the two versions apart, and
-- a routine a version lacks has nothing to check. Any other body of the eight
-- is refused, and any other overload or Storage routine PUBLIC may run, as
-- before. The other 14 stay pinned without their bodies, as before.

-- 20261221045330's check.
do $$
declare
  caller_path pg_catalog.text := pg_catalog.current_setting('search_path');
  receiver pg_catalog.oid := 'ops_astro_live_receiver'::regrole;
  api pg_catalog.oid[];
  exposed pg_catalog.text[] := array['public','graphql_public'];
  declaration pg_catalog.text;
  postgrest_names pg_catalog.bool;
  token pg_catalog.text;
  identifiers pg_catalog.text[];
  quoted pg_catalog.bool;
  i pg_catalog.int4;
  ch pg_catalog.text;
  schemas pg_catalog.text[] := array['public','ops','storage','realtime'];
  messages pg_catalog.oid;
  sender pg_catalog.oid;
  hit pg_catalog.text;
begin
  set local search_path = pg_catalog, pg_temp;

  select array_agg(oid) into api
    from pg_roles where rolname in ('anon', 'authenticated', 'service_role');

  if api is not null then
    with reached(role) as (
      select 0::oid
      union
      select r.oid from pg_roles r
       where exists (select 1 from unnest(api) a(x) where pg_has_role(a.x, r.oid, 'member'))),
    used(rel) as (
      select c.oid
        from pg_class c
        join pg_namespace n on n.oid = c.relnamespace
       where n.nspname not in ('public', 'pg_catalog', 'information_schema')
         and exists (
           select 1
             from (select coalesce(c.relacl,
                                   acldefault(case when c.relkind = 'S' then 's'::"char"
                                                   else 'r'::"char" end, c.relowner)) as acl
                   union all
                   select t.attacl from pg_attribute t
                    where t.attrelid = c.oid and t.attnum > 0 and not t.attisdropped) l
             cross join lateral aclexplode(l.acl) g
            where g.grantee in (select role from reached))),
    -- a routine's schema, name and argument types, printed alike under any search_path
    sigs(fn, sig) as (
      select f.oid, format('%s.%s(%s)', n.nspname, f.proname, oidvectortypes(f.proargtypes))
        from pg_proc f join pg_namespace n on n.oid = f.pronamespace),
    pinned(name, cmd, qual, chk, calls) as (
      values
        ('ops_carry_receive', 'r',
         '((extension = ''broadcast''::text) AND public.ops_carry_may_join(realtime.topic()))', '',
         array['public.ops_carry_may_join(text)', 'realtime.topic()']),
        ('ops_carry_send', 'a', '',
         '((extension = ''broadcast''::text) AND (realtime.topic() ~~ ''carry:%:call:%''::text)'
         ' AND public.ops_carry_may_join(realtime.topic()))',
         array['public.ops_carry_may_join(text)', 'realtime.topic()']),
        ('ops_live_receive', 'r',
         '((extension = ''broadcast''::text) AND public.ops_live_may_receive(realtime.topic()))', '',
         array['public.ops_live_may_receive(text)', 'realtime.topic()'])),
    -- the full definition of every routine of this repo's that a pinned policy reaches, its
    -- callees included (pg_get_functiondef under this block's search_path: body, SET, SECURITY
    -- DEFINER, volatility, language); Realtime's topic() is the platform's, pinned by name
    defs(policy, fn, sum) as (
      select k.policy, x.fn, x.sum
        from (values ('ops_carry_receive'), ('ops_carry_send')) k(policy)
        cross join (values
          ('public.ops_carry_may_join(text)', '1402cbd87e26bc62d755a11caac2d8d4'),
          -- Includes the idle rule from 20261210192107_session_renewals.
          ('ops.session_refusal(text, uuid, bigint, boolean, boolean, boolean)',
           '22892e23c5e1f87623a54de84b174619'),
          ('ops.session_ended(uuid, text, bigint, integer)', 'ec953d2ac89334daef8ec78887523b74'),
          ('ops.login_verified_factors(text)', 'ae7dd457a011019026989a0dc52d86ba')) x(fn, sum)
      union all
      -- The read-domain and public legal topics from 20261213225400_live_read_domains.
      values ('ops_live_receive', 'public.ops_live_may_receive(text)',
              'f9e854980784b5cb105cd16657d8fa09')),
    -- the tables the carry routines above read, which must stay ordinary tables owned by the
    -- role that owns those routines (a view in one's place answers as it likes)
    reads(policy, rel) as (
      select k.policy, r.rel
        from (values ('ops_carry_receive'), ('ops_carry_send')) k(policy)
        cross join (values
          ('ops', 'ended_provider_sessions'), ('ops', 'ended_subject_sessions'),
          ('ops', 'second_factor_subjects'), ('ops', 'subject_resets'),
          ('ops', 'session_renewals'),
          ('public', 'access_endings'), ('public', 'actor_logins'), ('public', 'actors'),
          ('public', 'conversation_agent_members'), ('public', 'conversations'),
          ('public', 'leases'), ('public', 'logins'), ('public', 'memberships'),
          ('public', 'model_call_carriers'), ('public', 'model_calls'),
          ('public', 'person_logins')) x(nsp, rel_name)
        cross join lateral (select array[x.nsp, x.rel_name] as rel) r),
    cron_pinned(policy) as (
      select p.oid
        from pg_policy p
        join pg_class c on c.oid = p.polrelid
        join pg_namespace n on n.oid = c.relnamespace
        join pg_roles o on o.oid = c.relowner
        join pg_extension e on e.extname = 'pg_cron' and e.extowner = o.oid
        join (values ('job', 'cron_job_policy'),
                     ('job_run_details', 'cron_job_run_details_policy')) k(rel, policy)
          on k.rel = c.relname and k.policy = p.polname
       where n.nspname = 'cron' and n.nspowner = o.oid
         and o.rolname = 'supabase_admin' and o.rolsuper
         and not pg_has_role(current_user, o.oid, 'member')
         and not pg_has_role(session_user, o.oid, 'member')
         and c.relkind = 'r' and c.relrowsecurity
         and p.polpermissive and p.polcmd = '*' and p.polroles = array[0::oid]
         and pg_get_expr(p.polqual, p.polrelid) = '(username = CURRENT_USER)'
         and p.polwithcheck is null
         and exists (select 1 from pg_attribute a
                      where a.attrelid = c.oid and a.attname = 'username'
                        and a.attnum > 0 and not a.attisdropped
                        and a.atttypid = 'text'::regtype
                        and a.attcollation = 'pg_catalog."default"'::regcollation)
         and exists (select 1 from pg_depend d
                      where d.classid = 'pg_class'::regclass and d.objid = c.oid
                        and d.objsubid = 0 and d.refclassid = 'pg_extension'::regclass
                        and d.refobjid = e.oid and d.deptype = 'e')
         and exists (select 1 from pg_depend d
                      where d.classid = 'pg_namespace'::regclass and d.objid = n.oid
                        and d.objsubid = 0 and d.refclassid = 'pg_extension'::regclass
                        and d.refobjid = e.oid and d.deptype = 'e')),
    found(h) as (
      select format('%s on %s, for %s, to %s', p.polname, c.oid::regclass,
                    case p.polcmd when 'r' then 'SELECT' when 'a' then 'INSERT'
                                  when 'w' then 'UPDATE' when 'd' then 'DELETE' else 'ALL' end,
                    (select string_agg(case when x = 0 then 'PUBLIC' else pg_get_userbyid(x) end,
                                       ', ' order by o)
                       from unnest(p.polroles) with ordinality u(x, o)))
        from pg_policy p
        join pg_class c on c.oid = p.polrelid
        join pg_namespace n on n.oid = c.relnamespace
       where p.polpermissive
         and c.oid in (select rel from used)
         and p.oid not in (select policy from cron_pinned)
         and not (n.nspname = 'realtime' and c.relname = 'messages'
                  and p.polroles = array[(select oid from pg_roles where rolname =
                    case when p.polname = 'ops_live_receive'
                      then 'ops_astro_live_receiver' else 'authenticated' end)]
                  and exists (select 1 from pinned k
                               where k.name = p.polname and k.cmd = p.polcmd::text
                                 and k.qual = coalesce(pg_get_expr(p.polqual, p.polrelid), '')
                                 and k.chk = coalesce(pg_get_expr(p.polwithcheck, p.polrelid), '')
                                 and k.calls = (select array_agg(distinct s.sig order by s.sig)
                                                  from pg_depend d
                                                  join sigs s on s.fn = d.refobjid
                                                 where d.classid = 'pg_policy'::regclass
                                                   and d.objid = p.oid
                                                   and d.refclassid = 'pg_proc'::regclass)
                                 and not exists (
                                   select 1 from defs x
                                    where x.policy = p.polname
                                      and not exists (
                                        select 1 from defs y
                                          join sigs s on s.sig = y.fn
                                          join pg_proc f on f.oid = s.fn
                                         where y.policy = x.policy and y.fn = x.fn
                                           -- pg_get_functiondef refuses aggregates
                                           and case when f.prokind in ('f', 'p')
                                                    then md5(pg_get_functiondef(f.oid)) end = y.sum))
                                 and not exists (
                                   select 1 from reads t
                                    where t.policy = p.polname
                                      and not exists (
                                        select 1 from pg_class c2
                                          join pg_namespace n2 on n2.oid = c2.relnamespace
                                         where n2.nspname = t.rel[1] and c2.relname = t.rel[2]
                                           and c2.relkind = 'r'
                                           and c2.relowner = (select f.proowner from pg_proc f
                                                                join sigs s on s.fn = f.oid
                                                               where s.sig = 'public.ops_carry_may_join(text)')))))
      union all
      -- a routine with public on its path, or a session's path, may pick these over pg_catalog's
      select format('operator public.%s(%s, %s), named as one in pg_catalog', o.oprname,
                    coalesce(format_type(nullif(o.oprleft, 0), null), 'none'),
                    coalesce(format_type(nullif(o.oprright, 0), null), 'none'))
        from pg_operator o
       where o.oprnamespace = (select oid from pg_namespace where nspname = 'public')
         and exists (select 1 from pg_operator x
                      where x.oprnamespace = 'pg_catalog'::regnamespace and x.oprname = o.oprname)
      union all
      select format('routine public.%s(%s), named as one in pg_catalog', f.proname,
                    oidvectortypes(f.proargtypes))
        from pg_proc f
       where f.pronamespace = (select oid from pg_namespace where nspname = 'public')
         and exists (select 1 from pg_proc x
                      where x.pronamespace = 'pg_catalog'::regnamespace and x.proname = f.proname)
      union all
      -- unnamed, pg_catalog is searched first; named after another schema, it is not
      select format('search_path %s stored for %s', v.path,
                    case when g.setrole <> 0 then 'role ' || pg_get_userbyid(g.setrole)
                         else 'database ' || (select datname from pg_database where oid = g.setdatabase) end)
        from pg_db_role_setting g
        cross join lateral unnest(g.setconfig) e(config)
        cross join lateral (select substr(e.config, length('search_path=') + 1) as path) v
       where g.setdatabase in (0, (select oid from pg_database where datname = current_database()))
         and e.config like 'search_path=%'
         and array_position(regexp_split_to_array(replace(v.path, '"', ''), '\s*,\s*'), 'pg_catalog') > 1
      union all
      select format('%s without row security', c.oid::regclass)
        from pg_class c
        join pg_namespace n on n.oid = c.relnamespace
       where not c.relrowsecurity
         and ((n.nspname = 'realtime' and c.relname = 'messages')
              or (n.nspname = 'cron' and c.relname in ('job', 'job_run_details')
                  and c.oid in (select rel from used))))
    select found.h into hit from found order by 1 limit 1;
    if hit is not null then
      raise exception 'API-role catalogue check failed: %', hit;
    end if;
  end if;


  if exists (select 1 from pg_roles where oid=receiver and
      (rolcanlogin or rolinherit or rolsuper or rolbypassrls or rolcreatedb or rolcreaterole or rolreplication))
     or exists (select 1 from pg_auth_members where member=receiver) then
    raise exception 'Live receiver reachability check failed: receiver must be NOLOGIN without elevated attributes or memberships';
  end if;
  if exists (select 1 from pg_roles where
      rolname in ('authenticator','supabase_storage_admin','anon','authenticated','service_role')
      and (pg_has_role(oid,receiver,'MEMBER') or pg_has_role(oid,receiver,'SET'))) then
    raise exception 'Live receiver reachability check failed: API or Storage identity can switch to receiver';
  end if;
  if to_regnamespace('realtime') is not null then
    -- A catalogue check must work for a caller without Realtime access.
    -- Resolve exact objects through pg_catalog, then inspect the receiver's
    -- rights by OID. Name-based privilege lookups require the caller's USAGE.
    select c.oid into messages
      from pg_class c join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'realtime' and c.relname = 'messages';
    select p.oid into sender
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'realtime' and p.proname = 'send'
       and oidvectortypes(p.proargtypes) = 'jsonb, text, text, boolean';
    if not has_schema_privilege(receiver,
           (select oid from pg_namespace where nspname = 'realtime'), 'USAGE')
       or messages is null or not has_table_privilege(receiver, messages, 'SELECT') then
      raise exception 'Live receiver reachability check failed: receiver lacks realtime USAGE or messages SELECT';
    end if;
  if has_table_privilege(receiver,messages,'INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER,MAINTAIN')
     or has_any_column_privilege(receiver,messages,'INSERT,UPDATE,REFERENCES')
     or exists (select 1 from pg_policy where polrelid=messages
        and polpermissive and polcmd in ('a','*') and (0::oid=any(polroles) or receiver=any(polroles)))
     or not exists (select 1 from pg_class where oid=messages and relrowsecurity)
     or exists (select 1 from pg_proc where oid=sender and prosecdef) then
    raise exception 'Live receiver reachability check failed: receiver has a broadcast write path';
  end if;

  -- FABLE1422: the live catalogue has these 19 unavoidable PUBLIC routines.
  -- Pin signatures AND the provider ownership/ACL rule. An unknown helper or
  -- owner/definer/grant-option drift is refused, including an overload.
  -- MIGFAIL1055: production also carries Supabase Storage's own routines (20 now),
  -- which PUBLIC may run by default (no ACL). A receiver cannot reach them only
  -- while it has no USAGE on storage, so each is pinned by exact signature under
  -- the same provider rule AND only while that USAGE is absent; a further
  -- Storage routine, an overload, or drift in owner, definer or grant is refused.
  if exists (
    select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
     where n.nspname = any(schemas) and has_function_privilege(receiver,p.oid,'EXECUTE')
       and p.oid is distinct from to_regprocedure('public.ops_live_may_receive(text)')
       and not (
        (n.nspname='realtime' and pg_get_userbyid(p.proowner)='supabase_realtime_admin'
         and not p.prosecdef and p.prokind='f'
         -- A plain PostgreSQL test owner is a superuser; hosted postgres is not.
         and ((select rolsuper from pg_roles where rolname='postgres')
              or not has_function_privilege('postgres',p.oid,'EXECUTE WITH GRANT OPTION'))
         and exists (select 1 from aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
                     where a.grantee=0 and a.privilege_type='EXECUTE' and not a.is_grantable)
         and format('%s.%s(%s)',n.nspname,p.proname,replace(oidvectortypes(p.proargtypes),', ',',')) in (
           select signature from (values
        ('realtime.apply_rls(jsonb,integer)'),
        ('realtime.authorize(text,text,text,text,text,text[],text[])'),
        ('realtime.broadcast_changes(text,text,text,text,text,record,record,text)'),
        ('realtime.build_prepared_statement_sql(text,regclass,realtime.wal_column[])'),
        ('realtime.cast(text,regtype)'),
        ('realtime.check_equality_op(realtime.equality_op,regtype,text,text)'),
        ('realtime.check_equality_op(realtime.equality_op,regtype,text,text,boolean)'),
        ('realtime.filters_hash(realtime.user_defined_filter[])'),
        ('realtime.is_visible_through_filters(realtime.wal_column[],realtime.user_defined_filter[])'),
        ('realtime.list_changes(name,name,integer,integer)'),
        ('realtime.list_changes_sync(name,name,integer,integer)'),
        ('realtime.quote_wal2json(regclass)'),
        ('realtime.send(jsonb,text,text,boolean)'),
        ('realtime.send_binary(bytea,text,text,boolean)'),
        ('realtime.settled_changes(name,integer,text[])'),
        ('realtime.subscription_check_filters()'),
        ('realtime.to_regrole(text)'),
        ('realtime.topic()'),
        ('realtime.wal2json_escape_identifier(text)')
           ) pinned(signature)))
        or (n.nspname='storage' and pg_get_userbyid(p.proowner)='supabase_storage_admin'
         and not p.prosecdef and p.prokind='f'
         and not has_schema_privilege(receiver,n.oid,'USAGE')
         and ((select rolsuper from pg_roles where rolname='postgres')
              or not has_function_privilege('postgres',p.oid,'EXECUTE WITH GRANT OPTION'))
         and exists (select 1 from aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
                     where a.grantee=0 and a.privilege_type='EXECUTE' and not a.is_grantable)
         -- #3893: the reviewed bodies, Storage's migration 73 then 83.
         and not exists (select 1 from (values
           ('storage.enforce_bucket_lifecycle_service_role()',
            array['7691066f4111610b457b74bdead6e80b','c517694a5eaa460a5516815ab42e1424']),
           ('storage.enforce_versioning_status_transition()',
            array['4cc0836bc06678a1abf7c410df0872ff']),
           ('storage.extension(text)',
            array['bce79333ef2d820058b82748654fa9f0','178c242b4bccc3bced55c5ce0c092a7e']),
           ('storage.filename(text)',
            array['1a7194c3389b54b72a89168c61f426c4','4cb1dcf931b39caa8a794fadab602c1c']),
           ('storage.foldername(text)',
            array['d74c9ac376970bf5b265ecb58e855df9','1344bb287655828cd7222f32e2b8a1bb'])
           ) reviewed(signature,bodies)
            where reviewed.signature=format('%s.%s(%s)',n.nspname,p.proname,replace(oidvectortypes(p.proargtypes),', ',','))
              and md5(p.prosrc)<>all(reviewed.bodies))
         and format('%s.%s(%s)',n.nspname,p.proname,replace(oidvectortypes(p.proargtypes),', ',',')) in (
           select signature from (values
        ('storage.allow_any_operation(text[])'),
        ('storage.allow_only_operation(text)'),
        ('storage.can_insert_object(text,text,uuid,jsonb)'),
        ('storage.enforce_bucket_lifecycle_service_role()'),
        ('storage.enforce_bucket_name_length()'),
        ('storage.enforce_versioning_status_transition()'),
        ('storage.extension(text)'),
        ('storage.filename(text)'),
        ('storage.foldername(text)'),
        ('storage.get_common_prefix(text,text,text)'),
        ('storage.get_size_by_bucket(text,text)'),
        ('storage.list_multipart_uploads_with_delimiter(text,text,text,integer,text,text,text)'),
        ('storage.list_objects_with_delimiter(text,text,text,integer,text,text,text,text,text,timestamp with time zone,text)'),
        ('storage.operation()'),
        ('storage.protect_bucket_control_columns()'),
        ('storage.protect_delete()'),
        ('storage.search(text,text,integer,integer,integer,text,text,text,text,text)'),
        ('storage.search_by_timestamp(text,text,integer,integer,text,text,text,text,text,text,text)'),
        ('storage.search_v2(text,text,integer,integer,text,text,text,text,text,text,timestamp with time zone,text,boolean)'),
        ('storage.update_updated_at_column()')
           ) pinned(signature))))
  ) then
    raise exception 'ops_astro_live_receiver has routine access outside its receive-only profile';
  end if;

  if exists (select 1 from pg_proc p
      where p.oid=to_regprocedure('public.ops_live_may_receive(text)') and (
        p.proowner is distinct from (select nspowner from pg_namespace where nspname='ops')
        or p.prorettype<>'boolean'::regtype or p.proconfig is distinct from array['search_path=pg_catalog']
        or exists (select 1 from aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
          where a.privilege_type<>'EXECUTE' or a.is_grantable or a.grantor<>p.proowner
            or a.grantee not in (p.proowner,receiver)))) then
    raise exception 'ops_astro_live_receiver receive helper owner or ACL differs from its pinned profile';
  end if;

  -- MIGFAIL1055: the Storage pins above hold only while the receiver has no
  -- USAGE on storage; refuse that USAGE (and on ops) here too, as the receiver
  -- migration does.
  if exists (select 1 from pg_namespace
      where nspname in ('ops', 'storage') and has_schema_privilege(receiver, oid, 'USAGE')) then
    raise exception 'ops_astro_live_receiver has schema usage outside its receive-only profile';
  end if;

  select array_agg(oid) into api from pg_roles
    where rolname in ('authenticator','anon','authenticated','service_role');
    for declaration, postgrest_names in
      select current_setting('pgrst.db_schemas',true),true
      union select current_setting('pgrst.db_schema',true),true
      union select current_setting('pgrst.db_extra_search_path',true),true
      union select boot_val,false from pg_show_all_settings() where name='search_path'
      union select substring(v from position('=' in v)+1),split_part(v,'=',1)<>'search_path'
        from pg_db_role_setting s cross join lateral unnest(s.setconfig) v
       where s.setdatabase in (0,(select oid from pg_database where datname=current_database()))
         and (s.setrole=0 or exists(select 1 from pg_roles r where r.oid=s.setrole
              and (r.rolname='authenticator' or r.oid=any(api)
                   or exists(select 1 from unnest(api) x where pg_has_role(x,r.oid,'member')))))
         and split_part(v,'=',1) in ('pgrst.db_schemas','pgrst.db_schema',
                                     'pgrst.db_extra_search_path','search_path')
    loop
      if declaration is null or declaration='' then continue; end if;
      -- PostgREST strips Unicode whitespace that the trims below would keep.
      if declaration ~ '[^ -~]' then
        raise exception 'Live receiver reachability check failed: malformed API schema declaration';
      end if;
      if postgrest_names then
        -- PostgREST splits on commas and trims; case and quote marks are literal.
        -- Keep these names in addition to the conservative SQL spellings below.
        exposed := exposed || array(
          select regexp_replace(name,'^[[:space:]]+|[[:space:]]+$','','g')
            from unnest(string_to_array(declaration,',')) names(name));
      end if;
      -- Split only commas outside quoted identifiers. parse_ident validates
      -- each complete token and resolves case and doubled quotes.
      token := ''; quoted := false; i := 1;
      while i <= length(declaration)+1 loop
        ch := substring(declaration from i for 1);
        if ch='"' then
          token := token || ch;
          if quoted and substring(declaration from i+1 for 1)='"' then
            token := token || '"'; i := i+2; continue;
          end if;
          quoted := not quoted;
        elsif (ch=',' and not quoted) or i=length(declaration)+1 then
          begin
            identifiers := parse_ident(token,true);
            if quoted or cardinality(identifiers)<>1 then raise exception 'invalid schema list'; end if;
          exception when others then
            raise exception 'Live receiver reachability check failed: malformed API schema declaration';
          end;
          if identifiers[1]='$user' then
            exposed := exposed || array(select rolname::text from pg_roles where oid=any(api));
          elsif identifiers[1] not in ('pg_catalog','information_schema','pg_temp')
                and identifiers[1] !~ '^pg_(temp|toast_temp)_[0-9]+$' then
            exposed := array_append(exposed,identifiers[1]);
          end if;
          token := '';
        else
          token := token || ch;
        end if;
        i := i+1;
      end loop;
    end loop;


  if 'realtime'=any(exposed) then
    raise exception 'Live receiver reachability check failed: realtime is exposed to the API';
  end if;
  end if;

  perform pg_catalog.set_config('search_path', caller_path, true);
end;
$$;

-- 20261208220000's check.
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
