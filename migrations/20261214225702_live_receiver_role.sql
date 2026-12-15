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
  connection_role text;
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

  grant usage on schema public, realtime to ops_astro_live_receiver;
  grant select on realtime.messages to ops_astro_live_receiver;
  grant execute on function realtime.topic(), public.ops_live_may_receive(text)
    to ops_astro_live_receiver;
  revoke execute on function public.ops_live_may_receive(text) from authenticated;
  alter policy ops_live_receive on realtime.messages to ops_astro_live_receiver;

  -- PUBLIC execute would let the receive role invoke the broadcaster. Existing
  -- API identities retain their ability to call it; their own RLS still governs writes.
  foreach connection_role in array array['anon', 'authenticated', 'service_role'] loop
    if exists (select 1 from pg_roles where rolname = connection_role)
       and has_function_privilege(connection_role, 'realtime.send(jsonb,text,text,boolean)', 'EXECUTE') then
      execute format('grant execute on function realtime.send(jsonb,text,text,boolean) to %I', connection_role);
    end if;
  end loop;

  -- The emitters run as their owner on every hosted task write. That owner may
  -- hold EXECUTE only through PUBLIC, so it gets its own grant first.
  foreach emitter in array emitters loop
    select pg_get_userbyid(proowner) into emitter_owner
      from pg_proc where oid = to_regprocedure(emitter);
    if emitter_owner is not null
       and has_function_privilege(emitter_owner, 'realtime.send(jsonb,text,text,boolean)', 'EXECUTE') then
      execute format('grant execute on function realtime.send(jsonb,text,text,boolean) to %I', emitter_owner);
    end if;
  end loop;

  revoke execute on function realtime.send(jsonb,text,text,boolean) from public;

  foreach emitter in array emitters loop
    select pg_get_userbyid(proowner) into emitter_owner
      from pg_proc where oid = to_regprocedure(emitter);
    if emitter_owner is not null
       and not has_function_privilege(emitter_owner, 'realtime.send(jsonb,text,text,boolean)', 'EXECUTE') then
      raise exception 'Live emitter % owner % cannot broadcast', emitter, emitter_owner;
    end if;
  end loop;

  foreach connection_role in array array['supabase_realtime_admin', 'supabase_admin'] loop
    if exists (select 1 from pg_roles where rolname = connection_role) then
      execute format('grant ops_astro_live_receiver to %I with inherit false, set true', connection_role);
      -- pg_has_role alone would pass for a superuser even when GRANT did nothing.
      if not exists (select 1 from pg_auth_members
          where roleid = receiver and member = connection_role::regrole
            and not inherit_option and set_option and not admin_option) then
        raise exception 'Realtime connection identity % cannot switch to the receive role', connection_role;
      end if;
    end if;
  end loop;

  if not has_schema_privilege(receiver, 'public', 'USAGE')
     or not has_schema_privilege(receiver, 'realtime', 'USAGE')
     or not has_table_privilege(receiver, 'realtime.messages', 'SELECT')
     or has_table_privilege(receiver, 'realtime.messages', 'INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
     or not has_function_privilege(receiver, 'public.ops_live_may_receive(text)', 'EXECUTE')
     or not has_function_privilege(receiver, 'realtime.topic()', 'EXECUTE')
     or has_function_privilege(receiver, 'realtime.send(jsonb,text,text,boolean)', 'EXECUTE')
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
  receiver oid := 'ops_astro_live_receiver'::regrole;
  messages oid := to_regclass('realtime.messages');
  schemas text[] := array['public', 'storage', 'ops', 'realtime'];
begin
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

  if exists (
    select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = any(schemas)
       and p.oid is distinct from to_regprocedure('public.ops_live_may_receive(text)')
       and p.oid is distinct from to_regprocedure('realtime.topic()')
       and has_function_privilege(receiver, p.oid, 'EXECUTE')
  ) then
    raise exception 'ops_astro_live_receiver has routine access outside its receive-only profile';
  end if;

  if exists (select 1 from pg_namespace
      where nspname in ('ops', 'storage') and has_schema_privilege(receiver, oid, 'USAGE')) then
    raise exception 'ops_astro_live_receiver has schema usage outside its receive-only profile';
  end if;
end;
$$;
