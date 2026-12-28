// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite conformance isolation: which renewable token a renewal renews: the current one rotates once, the one before gets it back, older ones are refused and end nothing; a refused refresh token ends the session, no answer from the provider changes nothing, a token minted for another session is never kept, and the factor time is carried unchanged
//
// Which cookie a renewal renews, and what the provider's answer does. The
// current token rotates once; the token before it gets the current one back
// with no second rotation (a lost answer, a second tab); any older token is
// refused, ends nothing and raises the replayed-cookie alert. A session kept
// under another key than the server's is refused and ends nothing. The provider refusing the kept refresh token ends
// the session at once; the provider not answering changes nothing; a token
// minted for another session is never kept. A renewal carries the provider's
// factor time as the provider gives it and asks for no factor of its own.

import { randomBytes } from 'node:crypto';
import { expect, it } from 'vitest';
import { createRenewalSealer } from '../../packages/core-records/src/index.ts';
import { serverUrl } from '../acceptance/world.ts';
import { signBearer } from '../support/sign-in.ts';
import { ended, rowOf } from './renewal-rows.ts';
import {
  adopted,
  asked,
  claimsFor,
  member,
  mintFor,
  now,
  provideWith,
  read,
  servedTo,
  renew,
  renewedToken,
  rotateAtProvider,
  signals,
  useRenewalWorld,
} from './renewal-world.ts';

useRenewalWorld('renewalb');

/** How many replayed-cookie signals the API raised in this case: each the kind alone, naming no one. */
const REPLAYED = JSON.stringify({ kind: 'renewal-cookie-replayed' });
const replays = (): number =>
  signals.filter((signal) => JSON.stringify(signal) === REPLAYED).length;

/** The claims a token carries, read back. */
const claimsOf = (token: string): Record<string, unknown> =>
  JSON.parse(Buffer.from(token.split('.')[1] ?? '', 'base64url').toString('utf8')) as Record<
    string,
    unknown
  >;

it.skipIf(serverUrl === undefined)(
  'the token before the current one gets the current one back, with no second rotation',
  async () => {
    const session = await adopted();
    const first = await renew(session.token);
    const current = renewedToken(first) ?? '';
    expect(current).not.toBe('');
    expect(asked).toHaveLength(1);

    const again = await renew(session.token);
    expect(again.status, again.text).toBe(200);
    expect(renewedToken(again)).toBe(current);
    expect(asked).toHaveLength(1);

    const fromCurrent = await renew(current);
    expect(fromCurrent.status).toBe(200);
    expect(fromCurrent.setCookies).toEqual([]);
    expect(asked).toHaveLength(1);
    expect(replays()).toBe(0);
  },
);

it.skipIf(serverUrl === undefined)(
  'a token older than the one before is refused, ends nothing and raises the replayed-cookie alert once',
  async () => {
    mintFor(600);
    const session = await adopted();
    const second = renewedToken(await renew(session.token)) ?? '';
    const third = renewedToken(await renew(second)) ?? '';
    expect(asked).toHaveLength(2);
    expect(third).not.toBe(second);

    expect(replays()).toBe(0);
    const old = await renew(session.token);
    expect(old.code).toBe('AUTH_SESSION_EXPIRED');
    expect(old.setCookies).toEqual([]);
    expect(asked).toHaveLength(2);
    expect(replays()).toBe(1);
    expect(await ended(session.sessionId)).toBe(false);
    expect(await servedTo(third)).toBe('ok');
    expect((await renew(second)).status).toBe(200);
  },
);

it.skipIf(serverUrl === undefined)(
  'a session kept under another key than the server holds is refused, ends nothing and asks the provider nothing',
  async () => {
    const session = await adopted({ sealedUnder: createRenewalSealer(randomBytes(32)) });
    const renewed = await renew(session.token);
    expect(renewed.code).toBe('AUTH_SESSION_EXPIRED');
    expect(renewed.setCookies).toEqual([]);
    expect(asked).toHaveLength(0);
    expect(await ended(session.sessionId)).toBe(false);
    expect(await rowOf(session.sessionId)).toMatchObject({ adopted: true });
  },
);

it.skipIf(serverUrl === undefined)(
  'the provider refusing the kept refresh token ends the session at once',
  async () => {
    const session = await adopted();
    provideWith(async () => await Promise.resolve({ ok: false, fault: 'refused' }));
    const renewed = await renew(session.token);
    expect(renewed.code).toBe('AUTH_SESSION_EXPIRED');
    expect(await ended(session.sessionId)).toBe(true);
    expect(await rowOf(session.sessionId)).toBeUndefined();
    expect((await read(session.token)).code).toBe('AUTH_SESSION_EXPIRED');
  },
);

it.skipIf(serverUrl === undefined)(
  'the provider not answering changes nothing, and the next renewal rotates',
  async () => {
    const session = await adopted();
    const before = await rowOf(session.sessionId);
    for (const fault of ['unreachable', 'slow', 'malformed', 'oversized'] as const) {
      provideWith(async () => await Promise.resolve({ ok: false, fault }));
      // oxlint-disable-next-line no-await-in-loop -- one renewal at a time
      const renewed = await renew(session.token);
      expect(renewed.status, fault).toBe(503);
      expect(renewed.setCookies, fault).toEqual([]);
    }
    expect(await rowOf(session.sessionId)).toEqual(before);
    expect(await ended(session.sessionId)).toBe(false);
    expect(await servedTo(session.token)).toBe('ok');

    provideWith(rotateAtProvider);
    const renewed = await renew(session.token);
    expect(renewed.status, renewed.text).toBe(200);
    expect(renewedToken(renewed)).toBeDefined();
  },
);

it.skipIf(serverUrl === undefined)(
  'a token the provider mints for another session or first sign-in is never kept, and ends the session',
  async () => {
    for (const other of ['session', 'first sign-in', 'subject'] as const) {
      // oxlint-disable-next-line no-await-in-loop -- one session at a time
      const session = await adopted();
      provideWith(async () => {
        const claims =
          other === 'session'
            ? claimsFor(session.subject)
            : other === 'subject'
              ? claimsFor(await member(), { sessionId: session.sessionId })
              : claimsFor(session.subject, { sessionId: session.sessionId, signedInAt: now() - 5 });
        return {
          ok: true,
          value: {
            accessToken: await signBearer({ ...claims }),
            refreshToken: 'stray',
            expiresIn: 600,
          },
        };
      });
      // oxlint-disable-next-line no-await-in-loop -- one renewal at a time
      const renewed = await renew(session.token);
      expect(renewed.code, other).toBe('AUTH_SESSION_EXPIRED');
      expect(renewed.setCookies, other).toEqual([]);
      // oxlint-disable-next-line no-await-in-loop -- one look at a time
      expect(await ended(session.sessionId), other).toBe(true);
    }
  },
);

it.skipIf(serverUrl === undefined)(
  'a renewal keeps the factor time the provider carries, and asks for no factor',
  async () => {
    const factorAt = now() - 50 * 60;
    const session = await adopted({ totp: factorAt });
    const renewed = await renew(session.token);
    const next = renewedToken(renewed) ?? '';
    expect(claimsOf(next)['amr']).toEqual(claimsOf(session.token)['amr']);
    expect(claimsOf(next)['aal']).toBe('aal2');
    // The refresh grant alone: no code, no factor call.
    expect(asked).toHaveLength(1);
  },
);
