// SPDX-License-Identifier: AGPL-3.0-only
/* eslint-disable max-lines-per-function -- the owner journey keeps its ordered checks together */
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { createGoTrueLogins } from '../../apps/api/auth/logins.ts';
import { createAuthAdminClient } from '../../apps/api/auth-admin-client.ts';
import { createAuthAdminHandler } from '../../apps/auth-admin/handler.ts';
import { providerPassword } from '../../apps/auth-admin/password.ts';
import { runAuthAdmin } from '../../apps/auth-admin/run.ts';
import { composeApi } from '../../apps/api/server.ts';
import { retryHostedJobs } from '../../apps/endings/hosted-pass.ts';
import { connect } from '../../packages/core-records/src/index.ts';
import { runtimeKeys } from '../../packages/core-runtime/src/runtime-config.ts';
import { pathOf } from '../../packages/core-wire/src/index.ts';
// @ts-expect-error -- existing local JavaScript tool has no declarations
import { serviceToken } from '../../scripts/local/signing-key.mjs';
import { bearer, call, personPath } from '../acceptance/world.ts';
import { noDatabase, useClientLoginWorld, w } from './c39-c-world.ts';
import {
  clientAccepted,
  teamAccepted,
  workerOf,
  pass,
  heardFor,
  mailedLinkIn,
} from './first-password-world.ts';

useClientLoginWorld();
const issuer = process.env['C40_AUTH_URL'];
const keysPath = process.env['SOL_AUTH_KEYS'] ?? '';

describe.skipIf(noDatabase || issuer === undefined)(
  'hosted first-password setup at the real provider',
  () => {
    it('provisions a teammate and a client by recorded jobs, sets each password through the function boundary, and serves their sign-in', async () => {
      const key = String(await serviceToken(JSON.parse(readFileSync(keysPath, 'utf8'))));
      const secret = randomBytes(32).toString('base64url');
      const password = randomBytes(24).toString('base64url');
      const edge = connect(w.db.appUrl, { source: 'runtime', max: 2 });
      try {
        const provider = createGoTrueLogins({
          baseUrl: issuer ?? '',
          adminKey: () => Promise.resolve(key),
        });
        const serve = createAuthAdminHandler({
          secret,
          run: async (request) =>
            await runAuthAdmin(
              {
                database: edge,
                provider,
                setPassword: providerPassword(issuer ?? '', key),
              },
              request,
            ),
        });
        const client = createAuthAdminClient(
          'https://project.example.test/auth/v1',
          secret,
          async (input, init) => await serve(new Request(input, init)),
        );
        const app = composeApi({
          database: w.db.app,
          admin: w.db.admin,
          keys: runtimeKeys(process.env),
          signIn: { issuer: issuer ?? '', keySetUrl: `${issuer}/.well-known/jwks.json` },
          authAdmin: client,
          passwordSet: {
            businesses: () => Promise.resolve([w.alpha, w.bravo]),
            dispatchPassword: async (request) => {
              const answer = await client({ job: 'password', ...request });
              return answer.ok ? 'set' : answer.code === 'PASSWORD_REFUSED' ? 'refused' : 'fault';
            },
          },
        }).app;
        const worker = await workerOf();
        await pass(worker);
        for (const accept of [teamAccepted, clientAccepted]) {
          // eslint-disable-next-line no-await-in-loop -- each person completes the journey before the next invitation
          const accepted = await accept();
          // eslint-disable-next-line no-await-in-loop -- each invitation is followed through to sign-in
          expect(await retryHostedJobs(w.db.admin, client)).toEqual({ owed: 0, faults: 0 });
          const start = w.provider.received.length;
          // eslint-disable-next-line no-await-in-loop -- mail follows provisioning
          await pass(worker, accepted.business);
          const { token } = mailedLinkIn(heardFor(accepted.address, start)[0]);
          // eslint-disable-next-line no-await-in-loop -- the mailed token is the sole password authority
          expect((await call(app, '/api/password/set', { token, password }, {})).status).toBe(200);
          // eslint-disable-next-line no-await-in-loop -- replay of the same token must fail
          expect((await call(app, '/api/password/set', { token, password }, {})).status).toBe(401);
          // eslint-disable-next-line no-await-in-loop -- sign in using the password just set
          const signedIn = await fetch(`${issuer}/token?grant_type=password`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ email: accepted.address, password }),
          });
          expect(signedIn.status).toBe(200);
          // eslint-disable-next-line no-await-in-loop -- inspect only the test session's token
          const session = (await signedIn.json()) as { access_token: string };
          const path = accepted.clientId === undefined ? 'session.person' : 'questionnaire.get';
          // eslint-disable-next-line no-await-in-loop -- the signed-in person reaches their own product surface
          const own = await call(
            app,
            personPath('alpha', pathOf(path)),
            accepted.clientId === undefined ? {} : { clientId: accepted.clientId },
            bearer(session.access_token),
          );
          expect(own.status).toBe(200);
        }
      } finally {
        await edge.close();
      }
    });
  },
);
