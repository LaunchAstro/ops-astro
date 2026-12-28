// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite conformance isolation: a renewable session ended at its idle end is refused AUTH_SESSION_IDLE at every renewal after, whether the renewal or the sweep ended it, and every other ending stays AUTH_SESSION_EXPIRED
//
// The page keeps a renewable sign-in's unsaved drafts only at its idle end,
// so the renewal says which ending it met. A session that ended after 8 hours
// with no input is refused `AUTH_SESSION_IDLE` at every renewal after: when
// the renewal itself ended it, when the sweep ended it first on another
// sign-in's insert, and when it is asked again after the row is gone. The
// server keeps that an idle end ended it; the door still answers
// `AUTH_SESSION_EXPIRED`, which sends the page to its renewal. Every other
// ending (a sign-out, the cookie given back, a password reset, every other
// session ended from another device) and a kept token that does not open stay
// `AUTH_SESSION_EXPIRED`, never idle, also when the session is then left past
// its idle time: an ending elsewhere in the last minute before the idle end
// leaves the renewal row, and neither its renewal nor the sweep reads it idle.

import { randomBytes } from 'node:crypto';
import { expect, it } from 'vitest';
import { createRenewalSealer } from '../../packages/core-records/src/identity/renewal-sealing.ts';
import {
  openResetWindow,
  settleResetWindow,
} from '../../packages/core-records/src/identity/sessions.ts';
import { SESSION_IDLE_SECONDS } from '../../packages/core-records/src/index.ts';
import { personPath, serverUrl } from '../acceptance/world.ts';
import { ended, idleFor, rowOf } from './renewal-rows.ts';
import {
  adopted,
  asked,
  cookieHeaders,
  giveBack,
  read,
  renew,
  renewedToken,
  send,
  useRenewalWorld,
  world,
  type Answered,
  type Session,
} from './renewal-world.ts';

useRenewalWorld('renewalidle');

/** Whether the server keeps that the session ended at its idle end. */
async function keptIdle(sessionId: string): Promise<boolean> {
  const rows = await world.db.admin.execute<{ readonly n: number }>(
    'select count(*)::int as n from ops.idle_ended_sessions where session_id = $1::uuid',
    [sessionId],
  );
  return (rows[0]?.n ?? 0) > 0;
}

/** A refused renewal: its status, its code and no token handed. */
function refusedAs(renewed: Answered): readonly [number, string | undefined, boolean] {
  return [renewed.status, renewed.code, renewedToken(renewed) !== undefined];
}

const IDLE = [401, 'AUTH_SESSION_IDLE', false] as const;
const EXPIRED = [401, 'AUTH_SESSION_EXPIRED', false] as const;

it.skipIf(serverUrl === undefined)(
  'a session its own renewal ends at the idle end is refused idle then and at every renewal after',
  async () => {
    const session = await adopted();
    await idleFor(session.sessionId, SESSION_IDLE_SECONDS + 1);
    expect(refusedAs(await renew(session.token, { inputSecondsAgo: 0 }))).toEqual(IDLE);
    expect(await rowOf(session.sessionId)).toBeUndefined();
    expect(await ended(session.sessionId)).toBe(true);
    expect(await keptIdle(session.sessionId)).toBe(true);
    expect(refusedAs(await renew(session.token))).toEqual(IDLE);
    // The door is unchanged: the page hands its refusal to the renewal.
    expect((await read(session.token)).code).toBe('AUTH_SESSION_EXPIRED');
    expect(asked).toEqual([]);
  },
);

it.skipIf(serverUrl === undefined)(
  'a session the sweep ends first, on another sign-in, is refused idle at its next renewal',
  async () => {
    const idle = await adopted();
    await idleFor(idle.sessionId, SESSION_IDLE_SECONDS + 1);
    // Another sign-in's row is inserted: the sweep ends every row idle past the limit.
    await adopted();
    expect(await rowOf(idle.sessionId)).toBeUndefined();
    expect(await ended(idle.sessionId)).toBe(true);
    expect(await keptIdle(idle.sessionId)).toBe(true);
    expect(refusedAs(await renew(idle.token, { inputSecondsAgo: 0 }))).toEqual(IDLE);
    expect(asked).toEqual([]);
  },
);

it.skipIf(serverUrl === undefined)(
  'a sign-out, the cookie given back and a password reset are refused expired, never idle',
  async () => {
    const signedOut = await adopted();
    const out = await send(
      personPath('alpha', '/account/sessions/sign-out'),
      cookieHeaders(signedOut.token),
      {},
    );
    expect(out.status, out.text).toBe(200);
    expect(refusedAs(await renew(signedOut.token))).toEqual(EXPIRED);

    const givenBack = await adopted();
    expect((await giveBack(givenBack.token)).status).toBe(200);
    expect(refusedAs(await renew(givenBack.token))).toEqual(EXPIRED);

    const reset = await adopted();
    await world.db.app.withBusiness(world.alpha, async (tx) => {
      await settleResetWindow(tx, await openResetWindow(tx, reset.subject));
    });
    expect(refusedAs(await renew(reset.token))).toEqual(EXPIRED);

    for (const one of [signedOut, givenBack, reset]) {
      // oxlint-disable-next-line no-await-in-loop -- one session at a time
      expect(await keptIdle(one.sessionId)).toBe(false);
    }
  },
);

/**
 * Signed out from the page, without the cookie given back, 30 seconds before
 * the idle end; the renewal row stays, and is then left past its idle time.
 */
async function signedOutThenIdle(session: Session): Promise<void> {
  await idleFor(session.sessionId, SESSION_IDLE_SECONDS - 30);
  const out = await send(
    personPath('alpha', '/account/sessions/sign-out'),
    cookieHeaders(session.token),
    {},
  );
  expect(out.status, out.text).toBe(200);
  expect(await rowOf(session.sessionId)).toBeDefined();
  await idleFor(session.sessionId, SESSION_IDLE_SECONDS + 1);
}

it.skipIf(serverUrl === undefined)(
  'a session signed out in the last minute before its idle end, then left past it, is refused expired by its renewal and after the sweep',
  async () => {
    const renewed = await adopted();
    const swept = await adopted();
    await signedOutThenIdle(renewed);
    await signedOutThenIdle(swept);
    // The renewal itself meets the row past its idle time.
    expect(refusedAs(await renew(renewed.token, { inputSecondsAgo: 0 }))).toEqual(EXPIRED);
    // Another sign-in's insert sweeps the other first.
    await adopted();
    expect(await rowOf(swept.sessionId)).toBeUndefined();
    expect(refusedAs(await renew(swept.token, { inputSecondsAgo: 0 }))).toEqual(EXPIRED);
    expect(await keptIdle(renewed.sessionId)).toBe(false);
    expect(await keptIdle(swept.sessionId)).toBe(false);
    expect(refusedAs(await renew(renewed.token))).toEqual(EXPIRED);
  },
);

it.skipIf(serverUrl === undefined)(
  'a password reset, or every other session ended from another device, then the idle time passed, is refused expired',
  async () => {
    const reset = await adopted();
    await world.db.app.withBusiness(world.alpha, async (tx) => {
      await settleResetWindow(tx, await openResetWindow(tx, reset.subject));
    });
    await idleFor(reset.sessionId, SESSION_IDLE_SECONDS + 1);
    expect(refusedAs(await renew(reset.token, { inputSecondsAgo: 0 }))).toEqual(EXPIRED);

    const left = await adopted();
    const phone = await adopted({ subject: left.subject });
    const endedOthers = await send(
      personPath('alpha', '/account/sessions/end-others'),
      cookieHeaders(phone.token),
      {},
    );
    expect(endedOthers.status, endedOthers.text).toBe(200);
    await idleFor(left.sessionId, SESSION_IDLE_SECONDS + 1);
    expect(refusedAs(await renew(left.token, { inputSecondsAgo: 0 }))).toEqual(EXPIRED);
  },
);

it.skipIf(serverUrl === undefined)(
  'a kept token that does not open under the server’s key is refused expired, never idle',
  async () => {
    const session = await adopted({ sealedUnder: createRenewalSealer(randomBytes(32)) });
    expect(refusedAs(await renew(session.token))).toEqual(EXPIRED);
    expect(await keptIdle(session.sessionId)).toBe(false);
  },
);
