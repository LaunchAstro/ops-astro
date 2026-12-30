// SPDX-License-Identifier: AGPL-3.0-only
//
// G4, closed as no worker endpoint (the orchestrator's ruling G4-SHAPE, option
// A). The re-plan (section 6) gives each worker a service identity scoped to
// its own endpoints on the web app. After STEP2-SHAPE the worker's jobs hold
// database logins only (the outbox forwarder, the backup and the drill), and
// `apps/worker` is an agent client under one delegation, so there is no worker
// endpoint to scope an identity to. This pins that: every route the API serves
// is a person's or an agent's command, or one of the named few, and the
// function entry reads no setting that could hold a worker's public half. A
// worker endpoint added later fails here and brings G4 back.

import { randomBytes } from 'node:crypto';
import { expect, it } from 'vitest';
import { keySetUrlFor } from '../../apps/api/auth/supabase.ts';
import { createFunctionHandler } from '../../apps/api/function.ts';
import { composeApi } from '../../apps/api/server.ts';
import { connect, connectAsAdmin } from '../../packages/core-records/src/index.ts';
import { runtimeKeys } from '../../packages/core-runtime/src/index.ts';
import { TEST_ISSUER as ISSUER } from '../support/sign-in.ts';

/** Nothing listens here: building the API opens no connection. */
const NOWHERE = 'postgres://app:g4@127.0.0.1:1/none';
const KEYRING = {
  DELEGATION_CREDENTIAL_KEY_ID: 'test/g4@1',
  DELEGATION_CREDENTIAL_KEYS: `test/g4@1:${randomBytes(32).toString('base64url')}`,
};
const COMMAND = /^POST \/api\/(?:a\/)?b\/:businessKey\/[a-z_]+\/[a-z_]+$/u;
const OTHERS = [
  'ALL /*',
  'ALL /api/*',
  // The security detector's step on the routes beside the surface (`BESIDE_THE_SURFACE`).
  'ALL /api/b/:businessKey/account/*',
  'ALL /api/b/:businessKey/live/*',
  // #2717: the trade, its end and the sign-in steps.
  'ALL /api/session/*',
  'GET /api/health',
  // C81: the published legal documents, public by design.
  'GET /api/public/b/:businessKey/legal/:document',
  // #2717: the installation's own copy, from the operating business, for the sign-in page.
  'GET /api/public/legal/:document',
  'GET /api/sign-in',
  // C59 and C58: the person's own factor and sessions, each admitted as that person.
  'POST /api/b/:businessKey/account/factor/enrol',
  'POST /api/b/:businessKey/account/factor/remove',
  'POST /api/b/:businessKey/account/factor/verify',
  'POST /api/b/:businessKey/account/sessions/end-others',
  'POST /api/b/:businessKey/account/sessions/list',
  // A renewable sign-in's next token, admitted by its own renewable cookie.
  'POST /api/b/:businessKey/account/sessions/renew',
  'POST /api/b/:businessKey/account/sessions/renew/end',
  'POST /api/b/:businessKey/account/sessions/sign-out',
  // C39-T: an invitation accepted, signed out, on its one-time link's token alone.
  'POST /api/enrol',
  // Published public documents admit only their own content-free live channel.
  'POST /api/public/b/:businessKey/legal/:document/live/realtime',
  'POST /api/public/legal/:document/live/realtime',
  'POST /api/session',
  // #2717: the sign-in steps, a verified bearer alone, no business named.
  'POST /api/session/abandon',
  'POST /api/session/business',
  'POST /api/session/end',
  'POST /api/session/factor',
  // #1452: the page's word that the provider refused a password; it names an email and nothing else.
  'POST /api/session/refused',
];
// A route whose name starts with either word could carry a worker's or a service role's identity.
// `privacy/set_overseas_service` (C81) is a command's own name. `service/list` (#2703, #2798) is a
// person's command, the business's services by name; it is let through by its exact name alone.
const NAMED_FOR_A_PERSON = ['service/list'];
const workerShaped = (routes: readonly string[]): readonly string[] =>
  routes.filter(
    (route) =>
      /(?<![a-z_])(?:worker|service)/iu.test(route) &&
      !(COMMAND.test(route) && NAMED_FOR_A_PERSON.some((name) => route.endsWith(`/${name}`))),
  );
/** A command's two routes, the person's and the agent's. */
const named = (name: string): readonly string[] => [
  `POST /api/b/:businessKey/${name}`,
  `POST /api/a/b/:businessKey/${name}`,
];
const SETTINGS = [
  // API-2: the function's instance ceiling, a number that divides the agent limits.
  'AGENT_QUOTA_INSTANCES',
  'ALERT_SCOPE_KEY',
  // #2880: caller secret for recorded Edge login jobs, never a worker's identity.
  'AUTH_ADMIN_SECRET',
  // Held-elsewhere settings are read only to reject their presence in the function.
  'BACKUP_RETENTION_URL',
  'BACKUP_SOURCE_URL',
  'BACKUP_STORE_URL',
  // #3284: the beta site's host, a second host the function answers on; it names no identity.
  'BETA_SERVED_HOST',
  // #4121: off, wrap-ups or purge, the switch of the conversations' sweep; it names no identity.
  'CONVERSATION_SWEEP',
  // C31: the custody broker's public key and its id; the function seals, never opens.
  'CUSTODY_KEY_ID',
  'CUSTODY_PUBLIC_KEY',
  'DATABASE_ADMIN_URL',
  'DATABASE_LOOKUP_URL',
  // #2717: the sign-in login, in ops_astro_sign_in alone; it reads business ids, never a worker's.
  'DATABASE_SIGN_IN_URL',
  'DATABASE_UPKEEP_URL',
  'DATABASE_URL',
  'DELEGATION_CREDENTIAL_KEYS',
  'DELEGATION_CREDENTIAL_KEY_ID',
  // #3342: the website form's signed way in: the business its enquiries go to, the form's name and
  // the key its sender signs with. The key proves one message and signs nobody in; the route files
  // enquiries and nothing else.
  'ENQUIRY_HOOK_BUSINESS',
  'ENQUIRY_HOOK_FORM',
  'ENQUIRY_HOOK_SECRET',
  // #2265, #2361: this deployment's own retired gate signing keys, read only to verify the
  // decision-chain rows signed under them; a credential like GATE_SIGNING_SECRET, never a worker's.
  'GATE_RETAINED_KEYS',
  'GATE_SIGNING_KEY_ID',
  'GATE_SIGNING_SECRET',
  'GOTRUE_URL',
  // #1277: the live Realtime key's id and private half, the deployment's own signing key for a
  // page's Realtime token, like GATE_SIGNING_SECRET; it signs no one in and is never a worker's.
  'LIVE_REALTIME_KEY_ID',
  'LIVE_REALTIME_SIGNING_KEY',
  // #4003: the media gate's store key and its scanner's secret, read only to reject their presence.
  'MEDIA_GATE_SCANNER_SECRET',
  'MEDIA_R2_KEY_ID',
  'MEDIA_R2_SECRET',
  'MODEL_BROKER_CARRIER',
  // #4208: the key this server signs an open form's pass with, and checks it with. A pass names a
  // business, a form and its version, and signs nobody in; it is never a worker's.
  'OPEN_FORMS_KEY',
  'OPS_ASTRO_CRASH_POINT',
  'OPS_ENVIRONMENT',
  // C55: the sink's DSN is checked only to refuse it; the web address is permitted (ORCH49).
  'OPS_ERROR_SINK_DSN',
  'OPS_ERROR_SINK_URL',
  // #2270: who is offered Hermes Agent, businessId:personId pairs; read to refuse it uncarried.
  'OPS_HERMES_PEOPLE',
  // #2880: activates token spending and Edge dispatch; the provider key stays in the Edge Function.
  'PASSWORD_SET',
  'RECOVERY_BUSINESS_KEYS',
  'RESTORE_KEY_FILE',
  'RESTORE_STORE_URL',
  'SERVED_HOST',
  // The key a renewable sign-in's kept tokens are sealed under; unset, no sign-in renews.
  'SESSION_RENEWAL_KEY',
  'SUPABASE_KEY_SET_URL',
  // S0-6: the provider's publishable key, public, for the page's sign-in.
  'SUPABASE_PUBLISHABLE_KEY',
  'SUPABASE_SERVICE_KEY',
  'SUPABASE_SERVICE_ROLE_KEY',
];

it.each([false, true])(
  'G4: every route is a command or named entry, with password recovery mounted=%s',
  (recovery) => {
    const { app } = composeApi({
      database: connect(NOWHERE),
      admin: connectAsAdmin(NOWHERE),
      signIn: { issuer: ISSUER, keySetUrl: keySetUrlFor('', ISSUER) ?? '' },
      keys: runtimeKeys(KEYRING),
      ...(recovery
        ? {
            passwordSet: {
              businesses: async () => await Promise.resolve([]),
              dispatchPassword: async () => await Promise.resolve('fault' as const),
            },
          }
        : {}),
    });
    const routes = [...new Set(app.routes.map((route) => `${route.method} ${route.path}`))];
    expect(routes.filter((route) => COMMAND.test(route)).length).toBeGreaterThan(40);
    expect(routes.filter((route) => !COMMAND.test(route)).toSorted()).toStrictEqual(
      [
        ...OTHERS,
        ...(recovery ? ['POST /api/password/request', 'POST /api/password/set'] : []),
      ].toSorted(),
    );
    expect(workerShaped(routes)).toStrictEqual([]);
  },
);

it('G4: of the routes named for a worker or a service, only the service.list command passes', () => {
  expect(
    workerShaped([...named('service/list'), ...named('privacy/set_overseas_service')]),
  ).toStrictEqual([]);
  const refused = [
    ...named('service/create'),
    ...named('service/list_all'),
    ...named('services/list'),
    ...named('worker/list'),
    ...named('record/service_list'),
    // The command's own two paths, by any method but POST (S2802-1).
    ...named('service/list').map((route) => route.replace(/^POST /u, 'GET ')),
    'GET /api/service/list',
    'ALL /api/b/:businessKey/service/*',
    'POST /api/b/:businessKey/service/list/extra',
  ];
  expect(workerShaped(refused)).toStrictEqual(refused);
});

it('G4: the function entry reads no setting that could hold a worker identity', () => {
  const read = new Set<string>();
  const given: Record<string, string> = {
    ...KEYRING,
    DATABASE_URL: NOWHERE,
    GOTRUE_URL: ISSUER,
    SERVED_HOST: 'ops.example.test',
    OPS_ENVIRONMENT: 'staging',
    ALERT_SCOPE_KEY: 'ab'.repeat(32),
    RECOVERY_BUSINESS_KEYS: 'none',
  };
  const settings = new Proxy(given, {
    get: (target, name) => {
      if (typeof name === 'string') read.add(name);
      return typeof name === 'string' ? target[name] : undefined;
    },
  });
  createFunctionHandler(settings);
  expect([...read].toSorted()).toStrictEqual(SETTINGS);
});
