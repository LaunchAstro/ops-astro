-- SPDX-License-Identifier: AGPL-3.0-only
--
-- #2657: the security definer functions in `public` belong to their owner,
-- the application or a named role, never to a hosted project's API roles.
--
-- A hosted Supabase project grants execute on every new function in `public`
-- to `anon`, `authenticated` and `service_role` by default. The definers below
-- revoked execute from `public` alone, so where that default holds those roles
-- kept it. Each is revoked from the three roles by name here, as
-- 20261207100000 does for its own eight. The carriage join check keeps
-- `authenticated`, which the carriage receive policies are evaluated as
-- (20261013010300); the live receive check already holds only that grant.
--
-- The default itself is withdrawn for functions this migrating role makes in
-- `public` from now on, so a later definer starts with no API-role grant;
-- `tests/tenancy/hosted-definer-grants.test.ts` fails on any that has one.
-- Plain Postgres and the self-hosted server have none of these roles, and the
-- block does nothing there. Any API role left holding execute on a public
-- definer (a revoke that only warned) fails the migration.

do $$
declare
  api_role text;
begin
  foreach api_role in array array['anon', 'authenticated', 'service_role'] loop
    if exists (select 1 from pg_roles where rolname = api_role) then
      execute format('revoke all on function
          public.conversation_agent_members_close(),
          public.enrolment_token_find(text),
          public.factor_login_live_elsewhere(uuid),
          public.handback_reports_append_only(),
          public.map_summary_on_link(),
          public.map_summary_on_map_part(),
          public.map_summary_on_record(),
          public.map_summary_refresh(uuid),
          public.model_call_carriers_ring(),
          public.model_route_room(text, integer),
          public.ops_carry_ring(uuid, uuid, uuid, uuid),
          public.password_reset_token_find(text),
          public.planned_runs_origin_is_approved(),
          public.take_lease(uuid, uuid, uuid, uuid, uuid, timestamptz, text)
        from %I', api_role);
      execute format('alter default privileges in schema public revoke execute on functions from %I',
                     api_role);
      if api_role <> 'authenticated' then
        execute format('revoke all on function public.ops_carry_may_join(text) from %I', api_role);
      end if;
    end if;
  end loop;
  -- A revoke a role may not make only warns: stop here instead of leaving a grant behind.
  if exists (
    select 1
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace,
           unnest(array['anon', 'authenticated', 'service_role']) as r(api_role)
     where n.nspname = 'public' and p.prosecdef
       and exists (select 1 from pg_roles where rolname = r.api_role)
       and has_function_privilege(r.api_role, p.oid, 'execute')
       and not (r.api_role = 'authenticated'
                and p.oid in ('public.ops_carry_may_join(text)'::regprocedure,
                              'public.ops_live_may_receive(text)'::regprocedure))
  ) then
    raise exception 'an API role still holds execute on a public security definer';
  end if;
end;
$$;
