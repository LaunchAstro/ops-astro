// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite conformance isolation: a renewable sign-in in use is served and renews 30 days after its first sign-in, and idle 8 hours is refused at the door and ended at its renewal without asking the provider; no answer names a fixed end
//
// A renewable sign-in has no fixed end (the owner's ruling of 11 December
// 2026): in use, it is served and renews however long ago its first sign-in
// was; 8 hours with no input ends it, at the door and at its renewal, without
// asking the provider. No answer names a fixed end.

import { expect, it } from 'vitest';
import { serverUrl } from '../acceptance/world.ts';
import { signBearer } from '../support/sign-in.ts';
import { ended, idleFor, rowOf } from './renewal-rows.ts';
import {
  adopted,
  asked,
  claimsFor,
  issueRefresh,
  member,
  now,
  read,
  renew,
  servedTo,
  trade,
  useRenewalWorld,
} from './renewal-world.ts';

useRenewalWorld('renewalnocap');

/** Thirty days, in seconds: well past any fixed end the session once had. */
const LONG_AGO = 30 * 24 * 60 * 60;

/** Eight hours and a minute, in seconds: past the idle limit. */
const IDLE_PAST = 8 * 60 * 60 + 60;

it.skipIf(serverUrl === undefined)(
  'a session in use 30 days after its first sign-in is served and renews, and no answer names a fixed end',
  async () => {
    const session = await adopted({ signedInAt: now() - LONG_AGO });
    expect(await servedTo(session.token)).toBe('ok');
    const renewed = await renew(session.token, { inputSecondsAgo: 0 });
    expect(renewed.status, renewed.text).toBe(200);
    expect(asked).toHaveLength(1);
    expect(renewed.body).not.toHaveProperty('capEndsAt');
    expect(await ended(session.sessionId)).toBe(false);
  },
);

it.skipIf(serverUrl === undefined)(
  'the same session idle 8 hours is refused at the door, and its renewal ends it without asking the provider',
  async () => {
    const session = await adopted({ signedInAt: now() - LONG_AGO });
    await idleFor(session.sessionId, IDLE_PAST);
    expect((await read(session.token)).code).toBe('AUTH_SESSION_EXPIRED');
    const renewed = await renew(session.token, { inputSecondsAgo: 0 });
    expect(renewed.code).toBe('AUTH_SESSION_IDLE');
    expect(renewed.setCookies).toEqual([]);
    expect(asked).toEqual([]);
    expect(await ended(session.sessionId)).toBe(true);
    expect(await rowOf(session.sessionId)).toBeUndefined();
  },
);

it.skipIf(serverUrl === undefined)('the trade that asks to renew names no fixed end', async () => {
  const subject = await member();
  const claims = claimsFor(subject, { signedInAt: now() - 3600 });
  const token = await signBearer({ ...claims });
  const answer = await trade(token, {
    renewable: true,
    businessKey: 'alpha',
    refreshToken: issueRefresh(claims),
  });
  expect(answer.status, answer.text).toBe(200);
  expect(answer.body['renewable']).toBe(true);
  expect(answer.body).not.toHaveProperty('capEndsAt');
});
