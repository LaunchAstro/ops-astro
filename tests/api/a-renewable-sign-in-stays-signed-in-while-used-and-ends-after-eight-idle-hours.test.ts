// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite conformance isolation: a sign-in the page asked to renew: a browser-session cookie the door serves past the 12 hours while the person gives input, refused after 8 idle hours, its refresh token kept on the server; a session nobody adopted keeps the 12 hours under any cookie name
//
// A sign-in the page asked to renew: a browser-session cookie (no `Max-Age`,
// so closing the browser drops it) that the door serves for as long as the
// person keeps using the app, 12 hours from the first sign-in or not, and
// refuses once 8 hours pass with no input. Its refresh token stays on the
// server. A session nobody adopted for renewal keeps the 12 hours, whatever
// cookie name its token is put under.

import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { renewableCookieNameFor, renewableIdOf } from '../../apps/api/auth/session.ts';
import {
  keepVerified,
  SESSION_ABSOLUTE_SECONDS,
  SESSION_IDLE_SECONDS,
} from '../../packages/core-records/src/index.ts';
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
  servedTo,
  renew,
  renewedToken,
  sealer,
  trade,
  useRenewalWorld,
  world,
} from './renewal-world.ts';

useRenewalWorld('renewala');

const HOUR = 60 * 60;

it.skipIf(serverUrl === undefined)(
  'the trade that asks to renew sets a browser-session cookie, answers no refresh token, and keeps it on the server',
  async () => {
    const subject = await member();
    const claims = claimsFor(subject);
    const token = await signBearer({ ...claims });
    const refreshToken = issueRefresh(claims);
    const answer = await trade(token, { renewable: true, businessKey: 'alpha', refreshToken });

    expect(answer.status, answer.text).toBe(200);
    expect(Object.keys(answer.body).toSorted()).toEqual(
      ['expiresAt', 'idleEndsAt', 'ok', 'renewable', 'session'].toSorted(),
    );
    expect(answer.text).not.toContain(refreshToken);
    expect(answer.body['idleEndsAt']).toBeGreaterThanOrEqual(now() + SESSION_IDLE_SECONDS - 5);
    expect(answer.body['idleEndsAt']).toBeLessThanOrEqual(now() + SESSION_IDLE_SECONDS + 1);
    expect(answer.setCookies).toHaveLength(1);
    const [pair = '', ...attributes] = (answer.setCookies[0] ?? '').split(';').map((p) => p.trim());
    expect(pair).toBe(`${renewableCookieNameFor(renewableIdOf(token) ?? '')}=${token}`);
    const lowered = attributes.map((a) => a.toLowerCase());
    expect(lowered).toEqual(
      expect.arrayContaining(['httponly', 'secure', 'samesite=lax', 'path=/api/b/']),
    );
    expect(lowered.some((a) => a.startsWith('max-age') || a.startsWith('expires'))).toBe(false);
    expect(await rowOf(String(claims['session_id']))).toMatchObject({ adopted: true });
    expect((await rowOf(String(claims['session_id'])))?.refresh_token).toBe(refreshToken);
    expect(await servedTo(token)).toBe('ok');
  },
);

it.skipIf(serverUrl === undefined)(
  'the kept tokens are sealed: a reader of the table finds neither, and the table refuses a token not sealed',
  async () => {
    const subject = await member();
    const claims = claimsFor(subject);
    const sessionId = String(claims['session_id']);
    const token = await signBearer({ ...claims });
    const refreshToken = issueRefresh(claims);
    const answer = await trade(token, { renewable: true, businessKey: 'alpha', refreshToken });
    expect(answer.status, answer.text).toBe(200);

    const [row] = await world.db.admin.execute<Record<string, unknown>>(
      'select * from ops.session_renewals where session_id = $1::uuid',
      [sessionId],
    );
    const stored = JSON.stringify(row);
    expect(stored).not.toContain(refreshToken);
    expect(stored).not.toContain(token);
    expect(stored).not.toContain(token.split('.')[1] ?? token);
    expect(row?.['refresh_sealed']).toMatch(/^v1\.[A-Za-z0-9_-]+$/u);
    expect(row?.['access_sealed']).toMatch(/^v1\.[A-Za-z0-9_-]+$/u);

    for (const [column, plain] of [
      ['refresh_sealed', refreshToken],
      ['access_sealed', token],
    ] as const) {
      // oxlint-disable-next-line no-await-in-loop -- one write at a time on the one connection
      await expect(
        world.db.app.withBusiness(world.alpha, async (tx) => {
          await tx.query(
            `update ops.session_renewals set ${column} = $2 where session_id = $1::uuid`,
            [sessionId, plain],
          );
        }),
        column,
      ).rejects.toThrow(/check constraint/u);
    }
  },
);

it.skipIf(serverUrl === undefined)(
  'a trade asking to renew with no refresh token kept or given gets today’s cookie and its 12 hours',
  async () => {
    const subject = await member();
    const signedInAt = now() - HOUR;
    const claims = claimsFor(subject, { signedInAt });
    const token = await signBearer({ ...claims });
    // The server reads its own clock, so the age is what was left at some second of this trade.
    const leftAtMost = signedInAt + SESSION_ABSOLUTE_SECONDS - now();
    const answer = await trade(token, { renewable: true, businessKey: 'alpha' });
    const leftAtLeast = signedInAt + SESSION_ABSOLUTE_SECONDS - now();
    expect(answer.status, answer.text).toBe(200);
    expect(answer.body).not.toHaveProperty('renewable');
    const maxAge = Number(/; max-age=(?<s>\d+)/iu.exec(answer.setCookies[0] ?? '')?.groups?.['s']);
    expect(maxAge).toBeLessThanOrEqual(leftAtMost);
    expect(maxAge).toBeGreaterThanOrEqual(leftAtLeast);
    expect(await rowOf(String(claims['session_id']))).toBeUndefined();
  },
);

it.skipIf(serverUrl === undefined)(
  'a session in use stays signed in past 12 hours from its first sign-in, and renews',
  async () => {
    const session = await adopted({ signedInAt: now() - 13 * HOUR });
    expect(await servedTo(session.token)).toBe('ok');
    const renewed = await renew(session.token, { inputSecondsAgo: 5 });
    expect(renewed.status, renewed.text).toBe(200);
    expect(asked).toHaveLength(1);
    const next = renewedToken(renewed);
    expect(next).toBeDefined();
    expect(await servedTo(next ?? '')).toBe('ok');
  },
);

it.skipIf(serverUrl === undefined)(
  'a session idle for 8 hours is refused at the door, and its renewal ends it for good',
  async () => {
    const session = await adopted();
    await idleFor(session.sessionId, SESSION_IDLE_SECONDS - 60);
    expect(await servedTo(session.token)).toBe('ok');

    await idleFor(session.sessionId, SESSION_IDLE_SECONDS + 1);
    expect((await read(session.token)).code).toBe('AUTH_SESSION_EXPIRED');
    const renewed = await renew(session.token, { inputSecondsAgo: 0 });
    expect(renewed.code).toBe('AUTH_SESSION_IDLE');
    expect(asked).toEqual([]);
    expect(await ended(session.sessionId)).toBe(true);
    expect(await rowOf(session.sessionId)).toBeUndefined();
  },
);

it.skipIf(serverUrl === undefined)(
  'a renewable cookie past its token’s expiry is kept by the door and renewed',
  async () => {
    const session = await adopted({ exp: now() - 30 });
    const door = await read(session.token);
    expect(door.code).toBe('AUTH_SESSION_EXPIRED');
    expect(door.setCookies.filter((c) => c.startsWith('ops-astro-session-r-'))).toEqual([]);

    const renewed = await renew(session.token);
    expect(renewed.status, renewed.text).toBe(200);
    expect(asked).toHaveLength(1);
    const next = renewedToken(renewed) ?? '';
    expect(renewableIdOf(next)).toBe(renewableIdOf(session.token));
    expect(await servedTo(next)).toBe('ok');
  },
);

it.skipIf(serverUrl === undefined)(
  'input the page reports moves the idle end forward, never back and never past now',
  async () => {
    const session = await adopted();
    await idleFor(session.sessionId, 7 * HOUR);
    const before = (await rowOf(session.sessionId))?.idle_ends_at ?? 0;
    expect(before).toBeLessThan(now() + HOUR + 5);

    const reported = await renew(session.token, { inputSecondsAgo: 60 });
    expect(reported.status, reported.text).toBe(200);
    const moved = Number(reported.body['idleEndsAt']);
    expect(moved).toBeGreaterThanOrEqual(now() - 60 + SESSION_IDLE_SECONDS - 5);
    expect(moved).toBeLessThanOrEqual(now() + SESSION_IDLE_SECONDS);

    const older = await renew(session.token, { inputSecondsAgo: 3 * HOUR });
    expect(Number(older.body['idleEndsAt'])).toBe(moved);
    const none = await renew(session.token);
    expect(Number(none.body['idleEndsAt'])).toBe(moved);
    for (const bad of [
      { inputSecondsAgo: -1 },
      { inputSecondsAgo: SESSION_IDLE_SECONDS + 1 },
      { inputSecondsAgo: 1.5 },
      { other: 1 },
    ]) {
      // oxlint-disable-next-line no-await-in-loop -- one renewal at a time
      expect((await renew(session.token, bad)).code, JSON.stringify(bad)).toBe(
        'COMMAND_BODY_INVALID',
      );
    }
  },
);

it.skipIf(serverUrl === undefined)(
  'a current token with more than 15 minutes left is answered without asking the provider or setting a cookie',
  async () => {
    const session = await adopted({ exp: now() + HOUR });
    const renewed = await renew(session.token, { inputSecondsAgo: 1 });
    expect(renewed.status, renewed.text).toBe(200);
    expect(asked).toEqual([]);
    expect(renewed.setCookies).toEqual([]);
    expect(renewed.body['expiresAt']).toBe(session.claims['exp']);
  },
);

it.skipIf(serverUrl === undefined)(
  'a token put under a renewable cookie by hand is refused one second past 12 hours and served inside them',
  async () => {
    const subject = await member();
    const past = await signBearer({
      ...claimsFor(subject, { signedInAt: now() - SESSION_ABSOLUTE_SECONDS - 1 }),
    });
    expect((await read(past)).code).toBe('AUTH_SESSION_EXPIRED');
    const inside = await signBearer({
      ...claimsFor(subject, { signedInAt: now() - SESSION_ABSOLUTE_SECONDS + 30 }),
    });
    expect(await servedTo(inside)).toBe('ok');
  },
);

it.skipIf(serverUrl === undefined)(
  'a code step’s kept token that no trade adopted keeps the 12 hours, and cannot renew',
  async () => {
    const subject = await member();
    const sessionId = randomUUID();
    const claims = claimsFor(subject, {
      sessionId,
      signedInAt: now() - SESSION_ABSOLUTE_SECONDS - 1,
    });
    const token = await signBearer({ ...claims });
    await world.db.app.withBusiness(world.alpha, async (tx) => {
      await keepVerified(
        tx,
        sessionId,
        subject,
        {
          accessToken: token,
          refreshToken: issueRefresh(claims),
        },
        sealer,
      );
    });
    expect((await read(token)).code).toBe('AUTH_SESSION_EXPIRED');
    expect((await renew(token)).code).toBe('AUTH_SESSION_EXPIRED');
    expect(asked).toEqual([]);
    expect(await ended(sessionId)).toBe(false);
  },
);

it.skipIf(serverUrl === undefined)(
  'a renewal with no row at all is refused and ends nothing',
  async () => {
    const subject = await member();
    const claims = claimsFor(subject);
    const token = await signBearer({ ...claims });
    expect((await renew(token)).code).toBe('AUTH_SESSION_EXPIRED');
    expect(asked).toEqual([]);
    expect(await ended(String(claims['session_id']))).toBe(false);
    expect(await servedTo(token)).toBe('ok');
  },
);
