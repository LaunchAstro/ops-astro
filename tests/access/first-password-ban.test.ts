// SPDX-License-Identifier: AGPL-3.0-only
//
// An ended login's ban against a password update, at the real login provider:
// the pinned GoTrue `tests/api/c40-password-set-provider-containers.mjs`
// starts (it sets C40_AUTH_URL and SOL_AUTH_KEYS; without them this skips).
// A password set that custody admitted just before an ending committed sends
// GoTrue's admin update of that user, the request `authPasswordAdapter`
// builds, either before the endings loop bans the user or after. Either way
// the ban stands once the loop has run: the update leaves `banned_until`
// where the ban put it, neither the new password nor any session's refresh
// token is honoured, and the API refuses every session of the login from the
// ending's commit, before the ban as after it.

import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createGoTrueLogins } from '../../apps/api/auth/logins.ts';
import { composeApi } from '../../apps/api/server.ts';
import { retryOwedSteps } from '../../apps/endings/pass.ts';
import type { LoginProvider } from '../../packages/core-commands/src/index.ts';
import { authPasswordAdapter } from '../../packages/core-connectors/src/index.ts';
import { runtimeKeys } from '../../packages/core-runtime/src/runtime-config.ts';
import { pathOf } from '../../packages/core-wire/src/index.ts';
// @ts-expect-error -- existing local JavaScript tool has no declarations
import { serviceToken } from '../../scripts/local/signing-key.mjs';
import { bearer, call, personPath } from '../acceptance/world.ts';
import { as, c, codeOf, noDatabase, useClientLoginWorld, w } from './c39-c-world.ts';
import { clientAccepted, teamAccepted, type Accepted } from './first-password-world.ts';

const issuer = process.env['C40_AUTH_URL'];
const keysPath = process.env['SOL_AUTH_KEYS'] ?? '';
const FIRST = 'a made-up first password 51c2';
const RACED = 'a made-up raced password 7e9d';
const YEAR_MS = 365 * 24 * 60 * 60 * 1000;

useClientLoginWorld();

let key = '';
let logins: LoginProvider;

beforeAll(async () => {
  if (issuer === undefined || noDatabase) return;
  key = String(await serviceToken(JSON.parse(readFileSync(keysPath, 'utf8'))));
  logins = createGoTrueLogins({ baseUrl: issuer, adminKey: () => Promise.resolve(key) });
});

afterAll(() => {
  key = '';
});

/** The API as the server composes it, signing in at GoTrue. */
const api = () =>
  composeApi({
    database: w.db.app,
    admin: w.db.admin,
    keys: runtimeKeys(process.env),
    signIn: { issuer: issuer ?? '', keySetUrl: `${issuer}/.well-known/jwks.json` },
  }).app;

/** GoTrue's admin update of one user's password, as custody sends it, at the direct server's root. */
async function setAtProvider(subject: string, password: string): Promise<number> {
  const built = authPasswordAdapter({ id: subject, password });
  const response = await fetch(`${issuer}/admin/users/${subject}`, {
    method: built.method,
    headers: { authorization: `Bearer ${key}`, apikey: key, 'content-type': 'application/json' },
    body: built.body,
  });
  await response.body?.cancel();
  return response.status;
}

/** The user's ban as GoTrue records it, read with the admin key; undefined when not banned. */
async function bannedUntil(subject: string): Promise<number | undefined> {
  const response = await fetch(`${issuer}/admin/users/${subject}`, {
    headers: { authorization: `Bearer ${key}`, apikey: key },
  });
  expect(response.status).toBe(200);
  const until = ((await response.json()) as Record<string, unknown>)['banned_until'];
  return typeof until === 'string' ? Date.parse(until) : undefined;
}

/** GoTrue's password sign-in: its status, and the session's tokens when it answered one. */
async function signIn(email: string, password: string) {
  const response = await fetch(`${issuer}/token?grant_type=password`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });
  const body = (await response.json()) as Record<string, unknown>;
  return {
    status: response.status,
    access: String(body['access_token'] ?? ''),
    refresh: String(body['refresh_token'] ?? ''),
  };
}

/** GoTrue's refresh of a session: its status alone. */
async function refreshed(refresh: string): Promise<number> {
  const response = await fetch(`${issuer}/token?grant_type=refresh_token`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ refresh_token: refresh }),
  });
  await response.body?.cancel();
  return response.status;
}

/** One read the login is served while its access holds: its own name, or a client's questionnaire. */
async function served(accepted: Accepted, access: string): Promise<number> {
  const read =
    accepted.clientId === undefined
      ? await call(api(), personPath('alpha', pathOf('session.person')), {}, bearer(access))
      : await call(
          api(),
          personPath('alpha', pathOf('questionnaire.get')),
          { clientId: accepted.clientId },
          bearer(access),
        );
  return read.status;
}

/** The login made at GoTrue by the endings loop, given a password, and signed in. */
async function signedInAtProvider(accepted: Accepted) {
  await retryOwedSteps(w.db.admin, w.db.app, logins, 0);
  expect(await bannedUntil(accepted.subject)).toBeUndefined();
  expect(await setAtProvider(accepted.subject, FIRST)).toBe(200);
  const session = await signIn(accepted.address, FIRST);
  expect(session.status).toBe(200);
  expect(await served(accepted, session.access)).toBe(200);
  return session;
}

/** The endings loop's pass, and the ban it leaves: at least a year off. */
async function banned(accepted: Accepted): Promise<number> {
  await retryOwedSteps(w.db.admin, w.db.app, logins, 0);
  const until = await bannedUntil(accepted.subject);
  expect(until).toBeGreaterThan(Date.now() + YEAR_MS - 60_000);
  return until ?? 0;
}

describe.skipIf(noDatabase || issuer === undefined)(
  "an ended login's ban, at the real provider",
  () => {
    it("a teammate's password updated after the ban: the ban stands, and no session or password is honoured", async () => {
      const team = await teamAccepted();
      const before = await signedInAtProvider(team);
      expect(codeOf(await as(c.admin, 'access.end', { holderId: team.personId }))).toBe('applied');
      // Refused from the ending's commit, before the provider has heard of it.
      expect(await served(team, before.access)).toBe(403);
      const until = await banned(team);

      expect(await setAtProvider(team.subject, RACED)).toBe(200);
      expect(await bannedUntil(team.subject)).toBe(until);
      expect((await signIn(team.address, RACED)).status).toBe(400);
      expect((await signIn(team.address, FIRST)).status).toBe(400);
      expect(await refreshed(before.refresh)).toBe(400);
      expect(await served(team, before.access)).toBe(403);
    });

    it("a client's password updated after the ending and before the ban: the ban still lands, and the session it allowed is refused throughout", async () => {
      const client = await clientAccepted();
      const before = await signedInAtProvider(client);
      expect(codeOf(await as(c.admin, 'client_login.revoke', { clientId: client.clientId }))).toBe(
        'applied',
      );
      expect(await setAtProvider(client.subject, RACED)).toBe(200);
      // Unbanned yet, so the provider signs the raced password in; the API refuses it all the same.
      const raced = await signIn(client.address, RACED);
      expect(raced.status).toBe(200);
      expect(await served(client, raced.access)).toBe(403);
      expect(await served(client, before.access)).toBe(403);

      await banned(client);
      expect((await signIn(client.address, RACED)).status).toBe(400);
      expect(await refreshed(raced.refresh)).toBe(400);
      expect(await refreshed(before.refresh)).toBe(400);
      expect(await served(client, raced.access)).toBe(403);
      expect(await served(client, before.access)).toBe(403);
    });
  },
);
