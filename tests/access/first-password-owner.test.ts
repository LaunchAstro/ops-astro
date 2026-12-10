// SPDX-License-Identifier: AGPL-3.0-only
/* eslint-disable max-lines-per-function -- the walk keeps its steps in one place */
//
// The owner check on made-up data, against the real login provider: the
// pinned GoTrue `tests/api/c40-password-set-provider-containers.mjs` starts
// (it sets C40_AUTH_URL and SOL_AUTH_KEYS; without them this skips). A
// teammate and a client's contact are each invited and their invitation
// mailed to the mock outbox; each accepts on the enrolment route; the
// endings loop's pass makes their logins at GoTrue with no password; the
// mail unit's pass mails each one link to the mock outbox; each sets a
// password through the composed API's password route, mounted by the
// server's own switch against the direct GoTrue, signs in at GoTrue
// with it, and is served by the API on that session. No password is set
// anywhere but through the mailed link.

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createGoTrueLogins } from '../../apps/api/auth/logins.ts';
import { PASSWORD_SET_PATH, type PasswordSetOptions } from '../../apps/api/password-set.ts';
import { passwordSetSettings, startPasswordSet } from '../../apps/api/password-set-settings.ts';
import { composeApi } from '../../apps/api/server.ts';
import { retryOwedSteps } from '../../apps/endings/pass.ts';
import { runtimeKeys } from '../../packages/core-runtime/src/runtime-config.ts';
import { pathOf } from '../../packages/core-wire/src/index.ts';
// @ts-expect-error -- existing local JavaScript tool has no declarations
import { serviceToken } from '../../scripts/local/signing-key.mjs';
import { bearer, call, personPath } from '../acceptance/world.ts';
import { noDatabase, useClientLoginWorld, w } from './c39-c-world.ts';
import {
  clientAccepted,
  heardFor,
  pass,
  passwordLinkIn,
  teamAccepted,
  workerOf,
  type Accepted,
} from './first-password-world.ts';

const issuer = process.env['C40_AUTH_URL'];
const keysPath = process.env['SOL_AUTH_KEYS'] ?? '';
const PASSWORD = 'a made-up first password 0b6a';

useClientLoginWorld();

let started:
  { readonly passwordSet: PasswordSetOptions; readonly stop: () => Promise<void> } | undefined;
let folder = '';
let key = '';

beforeAll(async () => {
  if (issuer === undefined || noDatabase) return;
  folder = mkdtempSync(join(tmpdir(), 'first-password-owner-'));
  key = String(await serviceToken(JSON.parse(readFileSync(keysPath, 'utf8'))));
  const credentialsFile = join(folder, 'credentials.json');
  writeFileSync(
    credentialsFile,
    JSON.stringify([
      {
        ref: 'auth_key',
        destination: 'auth',
        account: 'auth-1',
        value: key,
        kind: 'api_key',
        header: 'authorization',
      },
    ]),
    { mode: 0o600 },
  );
  // The server's own switch and start, against the direct GoTrue, as `main()` reads them.
  const settings = passwordSetSettings({
    GOTRUE_URL: issuer,
    PASSWORD_SET: 'on',
    PASSWORD_SET_CREDENTIALS_FILE: credentialsFile,
  });
  if (settings.kind !== 'on') throw new Error(`password set not on: ${settings.kind}`);
  started = await startPasswordSet(settings, async () => await Promise.resolve([w.alpha, w.bravo]));
}, 60_000);

afterAll(async () => {
  await started?.stop();
  if (folder !== '') rmSync(folder, { recursive: true, force: true });
});

/** The API as the server composes it, the password route mounted, signing in at GoTrue. */
function api() {
  return composeApi({
    database: w.db.app,
    admin: w.db.admin,
    keys: runtimeKeys(process.env),
    signIn: { issuer: issuer ?? '', keySetUrl: `${issuer}/.well-known/jwks.json` },
    ...(started === undefined ? {} : { passwordSet: started.passwordSet }),
  }).app;
}

/** GoTrue's password sign-in: its status, and the session's access token when it answered one. */
async function signIn(email: string, password: string) {
  const response = await fetch(`${issuer}/token?grant_type=password`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });
  const body = (await response.json()) as Record<string, unknown>;
  return { status: response.status, token: String(body['access_token'] ?? '') };
}

/** Made at GoTrue, mailed its link, password set through the route, then signed in. */
async function walk(accepted: Accepted, worker: string) {
  const logins = createGoTrueLogins({
    baseUrl: issuer ?? '',
    adminKey: () => Promise.resolve(key),
  });
  // Before its link: no password at GoTrue, so no sign-in.
  await retryOwedSteps(w.db.admin, w.db.app, logins, 0);
  expect((await signIn(accepted.address, PASSWORD)).status).toBe(400);
  const from = w.provider.received.length;
  expect(await pass(worker, accepted.business)).toMatchObject({ ok: true });
  const mails = heardFor(accepted.address, from);
  expect(mails).toHaveLength(1);
  const { token } = passwordLinkIn(mails[0]);
  const served = api();
  const set = await call(served, PASSWORD_SET_PATH, { token, password: PASSWORD }, {});
  expect(set.status, set.code).toBe(200);
  const session = await signIn(accepted.address, PASSWORD);
  expect(session.status).toBe(200);
  return { served, session: session.token };
}

describe.skipIf(noDatabase || issuer === undefined)('the owner check, at the real provider', () => {
  it('a teammate and a client each set a first password from the mailed link, sign in with it, and are served', async () => {
    const worker = await workerOf();
    expect(await pass(worker)).toMatchObject({ ok: true });

    const team = await teamAccepted();
    const teammate = await walk(team, worker);
    // A teammate just invited holds no grant yet: served what is only their own.
    const own = await call(
      teammate.served,
      personPath('alpha', pathOf('session.person')),
      {},
      bearer(teammate.session),
    );
    expect(own.status, own.code).toBe(200);
    expect(own.body['person']).toStrictEqual({ name: 'Tess Teammate' });

    const client = await clientAccepted();
    const contact = await walk(client, worker);
    const questionnaire = await call(
      contact.served,
      personPath('alpha', pathOf('questionnaire.get')),
      { clientId: client.clientId },
      bearer(contact.session),
    );
    expect(questionnaire.status, questionnaire.code).toBe(200);
    const teamRead = await call(
      contact.served,
      personPath('alpha', pathOf('invitation.list')),
      {},
      bearer(contact.session),
    );
    expect(teamRead.status).not.toBe(200);
  });
});
