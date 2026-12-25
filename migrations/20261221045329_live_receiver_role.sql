-- SPDX-License-Identifier: AGPL-3.0-only
-- A live token can receive its listed topics but cannot become an API caller.
-- Apply before the API starts minting this role. Old live tokens refresh within
-- five minutes; the page's periodic re-read continues during the transition.
do $$
begin
  create role ops_astro_live_receiver nologin noinherit nosuperuser nobypassrls
    nocreatedb nocreaterole noreplication;
exception when duplicate_object or unique_violation then null;
end;
$$;

do $$
declare
  receiver oid := 'ops_astro_live_receiver'::regrole;
  emitters text[] := array['public.ops_live_emit(text,text)', 'public.ops_carry_ring(uuid,uuid,uuid,uuid)'];
  emitter text;
  emitter_owner text;
begin
  if exists (select 1 from pg_roles where oid = receiver and
      (rolcanlogin or rolinherit or rolsuper or rolbypassrls or rolcreatedb or rolcreaterole or rolreplication))
     or exists (select 1 from pg_auth_members where member = receiver) then
    raise exception 'ops_astro_live_receiver has an unexpected role shape';
  end if;
  if exists (select 1 from pg_roles where
      rolname in ('authenticator', 'supabase_storage_admin', 'anon', 'authenticated', 'service_role')
      and pg_has_role(oid, receiver, 'MEMBER')) then
    raise exception 'An API or Storage identity can become ops_astro_live_receiver';
  end if;
  if exists (select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname in ('public', 'storage', 'ops') and c.relkind in ('r','p','v','m','f')
        and (has_table_privilege(receiver, c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
             or has_any_column_privilege(receiver, c.oid, 'SELECT,INSERT,UPDATE,REFERENCES')))
     or exists (select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname in ('public', 'storage', 'ops', 'realtime') and c.relkind = 'S'
        and case when c.relkind = 'S' then has_sequence_privilege(receiver, c.oid, 'USAGE,SELECT,UPDATE') else false end)
     or exists (select 1 from pg_namespace n
      where n.nspname in ('public', 'storage', 'ops', 'realtime')
        and has_schema_privilege(receiver, n.oid, 'CREATE')) then
    raise exception 'ops_astro_live_receiver has application or storage privileges';
  end if;
  if to_regnamespace('realtime') is null then
    return;
  end if;

  -- Old provider levels silently ignore GRANT without delegation. Refuse them
  -- before changing the policy; the migration runner rolls the whole batch back.
  if not has_schema_privilege(current_user, 'realtime', 'USAGE WITH GRANT OPTION')
     or not has_table_privilege(current_user, 'realtime.messages', 'SELECT WITH GRANT OPTION') then
    raise exception 'Hosted Realtime must delegate schema USAGE and messages SELECT WITH GRANT OPTION to the migrator before installing the live receiver';
  end if;
  if exists (select 1 from pg_proc
      where oid = to_regprocedure('realtime.send(jsonb,text,text,boolean)') and prosecdef) then
    raise exception 'Hosted realtime.send must run as its caller';
  end if;

  grant usage on schema public, realtime to ops_astro_live_receiver;
  grant select on realtime.messages to ops_astro_live_receiver;
  grant execute on function public.ops_live_may_receive(text) to ops_astro_live_receiver;
  revoke execute on function public.ops_live_may_receive(text) from authenticated;
  alter policy ops_live_receive on realtime.messages to ops_astro_live_receiver;

  -- Hosted send/topic EXECUTE comes through PUBLIC. The migrator has no grant
  -- option on these provider-owned routines. Keep those ACLs intact and prove
  -- the receiver has no login, API or broadcast path in the successor check
  -- and the real network tests. No message INSERT privilege or policy is added.
  foreach emitter in array emitters loop
    select pg_get_userbyid(proowner) into emitter_owner
      from pg_proc where oid = to_regprocedure(emitter);
    if emitter_owner is not null
       and not has_function_privilege(emitter_owner, 'realtime.send(jsonb,text,text,boolean)', 'EXECUTE') then
      raise exception 'Live emitter % owner % cannot broadcast', emitter, emitter_owner;
    end if;
  end loop;

  -- Realtime connects as supabase_admin, a hosted superuser. Native SET ROLE
  -- needs no pg_auth_members row, and reserved-role grants are forbidden to
  -- postgres. A non-superuser installation must already have a supported SET
  -- path; never create a reserved-role membership here. The object owner
  -- supabase_realtime_admin is not the connecting identity.
  if exists (select 1 from pg_roles where rolname = 'supabase_admin'
      and not pg_has_role(oid, receiver, 'SET')) then
    raise exception 'Realtime connection identity supabase_admin cannot switch to the receive role';
  end if;

  if not has_schema_privilege(receiver, 'public', 'USAGE')
     or not has_schema_privilege(receiver, 'realtime', 'USAGE')
     or not has_table_privilege(receiver, 'realtime.messages', 'SELECT')
     or has_table_privilege(receiver, 'realtime.messages', 'INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
     or not has_function_privilege(receiver, 'public.ops_live_may_receive(text)', 'EXECUTE')
     or not has_function_privilege(receiver, 'realtime.topic()', 'EXECUTE')
     or has_function_privilege('authenticated', 'public.ops_live_may_receive(text)', 'EXECUTE')
     or not exists (select 1 from pg_policy
         where polrelid = 'realtime.messages'::regclass and polname = 'ops_live_receive'
           and polroles = array[receiver] and polcmd = 'r') then
    raise exception 'Live receive privileges or policy were not installed';
  end if;
end;
$$;

-- PUBLIC grants and ownership count too. This runs even without Realtime,
-- and refuses an existing receiver whose capabilities exceed this contract.
do $$
declare
  caller_path pg_catalog.text := pg_catalog.current_setting('search_path');
  receiver oid := 'ops_astro_live_receiver'::regrole;
  messages oid := to_regclass('realtime.messages');
  schemas text[] := array['public', 'storage', 'ops', 'realtime'];
begin
  set local search_path = pg_catalog, pg_temp;
  if exists (
    select 1 from pg_shdepend
     where refclassid = 'pg_authid'::regclass and refobjid = receiver and deptype = 'o'
       and (dbid = 0 or dbid = (select oid from pg_database where datname = current_database()))
  ) then
    raise exception 'ops_astro_live_receiver owns an object outside its receive-only profile';
  end if;

  if exists (
    select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = any(schemas) and c.relkind in ('r','p','v','m','f')
       and (
         (c.oid is distinct from messages and (
           has_table_privilege(receiver, c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER,MAINTAIN')
           or has_any_column_privilege(receiver, c.oid, 'SELECT,INSERT,UPDATE,REFERENCES')))
         or (c.oid = messages and (
           has_table_privilege(receiver, c.oid, 'INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER,MAINTAIN')
           or has_any_column_privilege(receiver, c.oid, 'INSERT,UPDATE,REFERENCES')))
       )
  ) then
    raise exception 'ops_astro_live_receiver has relation access outside its receive-only profile';
  end if;


  -- FABLE1422: the live catalogue has these 19 unavoidable PUBLIC routines.
  -- Pin signatures AND the provider ownership/ACL rule. An unknown helper or
  -- owner/definer/grant-option drift is refused, including an overload.
  -- MIGFAIL1055: production also carries Supabase Storage's own 19 routines,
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
         and format('%s.%s(%s)',n.nspname,p.proname,replace(oidvectortypes(p.proargtypes),', ',',')) in (
           select signature from (values
        ('storage.allow_any_operation(text[])'),
        ('storage.allow_only_operation(text)'),
        ('storage.can_insert_object(text,text,uuid,jsonb)'),
        ('storage.enforce_bucket_lifecycle_service_role()'),
        ('storage.enforce_bucket_name_length()'),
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

  if exists (select 1 from pg_namespace
      where nspname in ('ops', 'storage') and has_schema_privilege(receiver, oid, 'USAGE')) then
    raise exception 'ops_astro_live_receiver has schema usage outside its receive-only profile';
  end if;
  perform pg_catalog.set_config('search_path', caller_path, true);
end;
$$;
