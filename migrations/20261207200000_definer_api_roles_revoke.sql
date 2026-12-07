-- SPDX-License-Identifier: AGPL-3.0-only
--
-- #2657: the security definer functions in `public` belong to their owner,
-- the application or a named role, never to a hosted project's API roles.
--
-- A hosted Supabase project grants execute on every new function in `public`
-- to `anon`, `authenticated` and `service_role` by default. The definers below
-- revoked execute from `public` alone, so where that default holds those roles
-- kept it. Each is revoked from the three roles here, one statement per
-- function and role, each named in the text, so the migration's grants read
-- from its text alone. The carriage join check keeps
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
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on function public.conversation_agent_members_close() from anon;
    revoke all on function public.enrolment_token_find(text) from anon;
    revoke all on function public.factor_login_live_elsewhere(uuid) from anon;
    revoke all on function public.handback_reports_append_only() from anon;
    revoke all on function public.map_summary_on_link() from anon;
    revoke all on function public.map_summary_on_map_part() from anon;
    revoke all on function public.map_summary_on_record() from anon;
    revoke all on function public.map_summary_refresh(uuid) from anon;
    revoke all on function public.model_call_carriers_ring() from anon;
    revoke all on function public.model_route_room(text, integer) from anon;
    revoke all on function public.ops_carry_ring(uuid, uuid, uuid, uuid) from anon;
    revoke all on function public.password_reset_token_find(text) from anon;
    revoke all on function public.planned_runs_origin_is_approved() from anon;
    revoke all on function public.take_lease(uuid, uuid, uuid, uuid, uuid, timestamptz, text) from anon;
    revoke all on function public.ops_carry_may_join(text) from anon;
    alter default privileges in schema public revoke execute on functions from anon;
  end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    revoke all on function public.conversation_agent_members_close() from authenticated;
    revoke all on function public.enrolment_token_find(text) from authenticated;
    revoke all on function public.factor_login_live_elsewhere(uuid) from authenticated;
    revoke all on function public.handback_reports_append_only() from authenticated;
    revoke all on function public.map_summary_on_link() from authenticated;
    revoke all on function public.map_summary_on_map_part() from authenticated;
    revoke all on function public.map_summary_on_record() from authenticated;
    revoke all on function public.map_summary_refresh(uuid) from authenticated;
    revoke all on function public.model_call_carriers_ring() from authenticated;
    revoke all on function public.model_route_room(text, integer) from authenticated;
    revoke all on function public.ops_carry_ring(uuid, uuid, uuid, uuid) from authenticated;
    revoke all on function public.password_reset_token_find(text) from authenticated;
    revoke all on function public.planned_runs_origin_is_approved() from authenticated;
    revoke all on function public.take_lease(uuid, uuid, uuid, uuid, uuid, timestamptz, text) from authenticated;
    alter default privileges in schema public revoke execute on functions from authenticated;
  end if;
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    revoke all on function public.conversation_agent_members_close() from service_role;
    revoke all on function public.enrolment_token_find(text) from service_role;
    revoke all on function public.factor_login_live_elsewhere(uuid) from service_role;
    revoke all on function public.handback_reports_append_only() from service_role;
    revoke all on function public.map_summary_on_link() from service_role;
    revoke all on function public.map_summary_on_map_part() from service_role;
    revoke all on function public.map_summary_on_record() from service_role;
    revoke all on function public.map_summary_refresh(uuid) from service_role;
    revoke all on function public.model_call_carriers_ring() from service_role;
    revoke all on function public.model_route_room(text, integer) from service_role;
    revoke all on function public.ops_carry_ring(uuid, uuid, uuid, uuid) from service_role;
    revoke all on function public.password_reset_token_find(text) from service_role;
    revoke all on function public.planned_runs_origin_is_approved() from service_role;
    revoke all on function public.take_lease(uuid, uuid, uuid, uuid, uuid, timestamptz, text) from service_role;
    revoke all on function public.ops_carry_may_join(text) from service_role;
    alter default privileges in schema public revoke execute on functions from service_role;
  end if;
  -- A revoke a role may not make only warns: stop here instead of leaving a grant behind.
  if exists (
    select 1
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace,
           pg_roles r
     where n.nspname = 'public' and p.prosecdef
       and r.rolname in ('anon', 'authenticated', 'service_role')
       -- A function's access list holds only the right to run it: an entry for
       -- public or for a role this role inherits from is that right.
       and exists (select 1
                     from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
                    where a.grantee = 0 or pg_has_role(r.oid, a.grantee, 'usage'))
       and not (r.rolname = 'authenticated'
                and p.oid in ('public.ops_carry_may_join(text)'::regprocedure,
                              'public.ops_live_may_receive(text)'::regprocedure))
  ) then
    raise exception 'an API role may still run a public security definer';
  end if;
end;
$$;
