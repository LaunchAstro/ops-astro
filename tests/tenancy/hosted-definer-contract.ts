// SPDX-License-Identifier: AGPL-3.0-only
//
// What `hosted-definer-grants.test.ts` expects the application's roles to execute.
// Not a suite.

/** The application's own roles on the definers it calls (migrations' grants). */
export const APPLICATION_CONTRACT: readonly (readonly [string, string])[] = [
  ['public.create_agent_actor(uuid,uuid,text)', 'ops_astro_app'],
  ['public.create_person_actor(uuid,uuid,uuid,uuid)', 'ops_astro_app'],
  ['public.create_worker_actor(uuid)', 'ops_astro_app'],
  ['public.enrolment_token_find(text)', 'ops_astro_app'],
  ['public.factor_login_live_elsewhere(uuid)', 'ops_astro_app'],
  [
    'public.issue_grant(text,uuid,text,uuid,text,text,boolean,boolean,uuid,uuid,timestamp with time zone)',
    'ops_astro_app',
  ],
  ['public.login_address_held_elsewhere(text)', 'ops_astro_app'],
  [
    'public.mint_delegation(uuid,uuid,uuid,uuid,text,text[],text[],uuid,text,text,timestamp with time zone,uuid)',
    'ops_astro_app',
  ],
  ['public.model_route_room(text,integer)', 'ops_astro_broker'],
  ['public.password_reset_token_find(text)', 'ops_astro_app'],
  ['public.record_gate_decision(jsonb,text,text,text)', 'ops_astro_app'],
  ['public.renew_delegation(uuid,uuid)', 'ops_astro_app'],
  ['public.take_lease(uuid,uuid,uuid,uuid,uuid,timestamp with time zone,text)', 'ops_astro_app'],
];
