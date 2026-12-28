// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: a token under the live key id is refused as bearer and cookie, with or without minting on
//
// #1277 PR 2, LB-D30 and LB-D34: once the live key is imported into the
// Supabase project its public half is in the same key set as the sign-in
// key, so a token signed with it and carrying GoTrue's issuer, audience and
// claims would verify. The API refuses any token whose `kid` is
// LIVE_REALTIME_KEY_ID, as a bearer and as the session cookie, both with the
// signing key set and with only the key id set (minting off: the rollback
// state). The same claims signed with the sign-in key are the control.
//
// Feature reds: on main the setting is ignored and the forged token signs in.

import {
  createPrivateKey,
  randomUUID,
  sign as signWith,
  type JsonWebKey as Jwk,
} from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sessionIdOf } from '../../apps/api/auth/session.ts';
import { asBrowser, signBearer } from '../support/sign-in.ts';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import { SAME_ORIGIN } from './session-cookie.fixture.ts';
import { authorised, ISSUER } from './fixture.ts';
import {
  createTokenWorld,
  handlerOf,
  HOST,
  LIVE_KEY_ID,
  type TokenWorld,
} from './live-token-world.ts';

let world: TokenWorld;

/** A JWT signed with the live key under its own `kid`, carrying `claims`. */
function signedWithLiveKey(claims: Record<string, unknown>): string {
  const head = Buffer.from(JSON.stringify({ alg: 'ES256', typ: 'JWT', kid: LIVE_KEY_ID })).toString(
    'base64url',
  );
  const body = Buffer.from(JSON.stringify(claims)).toString('base64url');
  const key = createPrivateKey({ key: JSON.parse(world.key.setting) as Jwk, format: 'jwk' });
  const signature = signWith('sha256', Buffer.from(`${head}.${body}`), {
    key,
    dsaEncoding: 'ieee-p1363',
  }).toString('base64url');
  return `${head}.${body}.${signature}`;
}

/** GoTrue's claims for the member's own sign-in: what a holder of the live key would forge. */
function goTrueClaims(): Record<string, unknown> {
  const now = Math.floor(Date.now() / 1000);
  return {
    sub: world.member.presented.subject,
    aud: 'authenticated',
    iss: ISSUER,
    role: 'authenticated',
    session_id: randomUUID(),
    exp: now + 600,
    iat: now,
    amr: [{ method: 'password', timestamp: now }],
  };
}

const capabilities = `https://${HOST}/api/b/alpha/session/capabilities`;

async function asBearer(handle: (request: Request) => Promise<Response>, token: string) {
  return await handle(
    new Request(capabilities, {
      method: 'POST',
      headers: { host: HOST, 'content-type': 'application/json', ...authorised(token) },
      body: JSON.stringify({}),
    }),
  );
}

async function asCookie(handle: (request: Request) => Promise<Response>, token: string) {
  const browser = asBrowser(token, async (input, init) => await handle(new Request(input, init)));
  return await browser(capabilities, {
    method: 'POST',
    headers: { host: HOST, 'content-type': 'application/json', ...SAME_ORIGIN },
    body: JSON.stringify({}),
  });
}

// eslint-disable-next-line max-lines-per-function -- one suite over one world
describe.skipIf(databaseUrlFromEnvironment() === undefined)(
  'the live key never signs anyone in to the API',
  { timeout: 120_000 },
  () => {
    beforeAll(async () => {
      world = await createTokenWorld('live_token_refusal');
    }, 240_000);

    afterAll(async () => {
      await world?.drop();
    });

    it.each([
      ['with the signing key set', {}],
      ['with only the key id set (minting off)', { LIVE_REALTIME_SIGNING_KEY: '' }],
    ])(
      '%s: GoTrue claims signed with the live key are refused, bearer and cookie',
      async (_n, over) => {
        const handle = handlerOf(world.settings(over));
        const control = await signBearer(goTrueClaims());
        expect(sessionIdOf(control)).not.toBe('');
        expect((await asBearer(handle, control)).status, 'control: the sign-in key').toBe(200);
        expect((await asCookie(handle, control)).status, 'control: the sign-in cookie').toBe(200);
        const forged = signedWithLiveKey(goTrueClaims());
        expect((await asBearer(handle, forged)).status).not.toBe(200);
        expect((await asCookie(handle, forged)).status).not.toBe(200);
      },
    );
  },
);
