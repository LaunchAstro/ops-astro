// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite conformance isolation: a factor verify on a renewing session keeps the provider's new refresh token on the server and its token pending for the trade, through a renewal meanwhile and past the 12 hours; the token it replaced gets no cookie and ends nothing
//
// A factor verify swaps the session's refresh token at the provider. For a
// session kept for renewal the server keeps the new one, and the verify's new
// access token waits as pending until the page trades it for the cookie; a
// verify on a session nobody kept keeps nothing, unless it is the code step
// that asked to renew. No renewal raises a cookie's assurance: a renewal
// between the step-up and its trade hands that cookie nothing (the provider's
// pair is kept for the session), and the token the trade replaced never renews
// again, even after a late answer put it back in the browser. No answer that
// leaves carries a refresh token: the account verify's answer is shaped
// without it.

import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { keepingRefresh } from '../../apps/api/auth/renewal-custody.ts';
import { digestOf } from '../../packages/core-records/src/index.ts';
import { serverUrl } from '../acceptance/world.ts';
import { signBearer } from '../support/sign-in.ts';
import { ended, rowOf } from './renewal-rows.ts';
import { presentedOf, stepUp, upgrading } from './renewal-step-up.ts';
import {
  adopted,
  asked,
  claimsFor,
  member,
  mintFor,
  now,
  servedTo,
  signals,
  renew,
  renewal,
  renewedToken,
  trade,
  useRenewalWorld,
  world,
} from './renewal-world.ts';

useRenewalWorld('renewald');

/** How many replayed-cookie signals the API raised since they were last cleared. */
const replays = (): number =>
  signals.filter((signal) => signal.kind === 'renewal-cookie-replayed').length;

it.skipIf(serverUrl === undefined)(
  'a step-up on a kept session keeps the new refresh token, and its token is pending until the page trades it',
  async () => {
    const session = await adopted();
    const signedInAt = Number((session.claims['amr'] as { timestamp: number }[])[0]?.timestamp);
    const provider = upgrading();
    const kept = keepingRefresh(provider, {
      database: world.db.app,
      businessId: world.alpha,
      presented: presentedOf(session.subject, session.sessionId, signedInAt),
      renewal,
      startsRenewal: false,
    });
    const verified = await kept.verify(session.token, 'factor-one', '123456');
    expect(verified.ok).toBe(true);
    const stepped = verified.ok ? verified.value.accessToken : '';

    const row = await rowOf(session.sessionId);
    expect(row?.refresh_token).toBe(provider.issued[0]);
    expect(row?.current_digest).toBe(digestOf(session.token));

    // The page trades the stepped-up token: it becomes the cookie's, renewable.
    const traded = await trade(stepped, { renewable: true, businessKey: 'alpha' });
    expect(traded.status, traded.text).toBe(200);
    expect(traded.body['renewable']).toBe(true);
    expect((await rowOf(session.sessionId))?.current_digest).toBe(digestOf(stepped));
    expect(await servedTo(stepped)).toBe('ok');
  },
);

it.skipIf(serverUrl === undefined)('a verify on a session nobody kept keeps nothing', async () => {
  const subject = await member();
  const sessionId = randomUUID();
  const claims = claimsFor(subject, { sessionId });
  const token = await signBearer({ ...claims });
  const kept = keepingRefresh(upgrading(), {
    database: world.db.app,
    businessId: world.alpha,
    presented: presentedOf(
      subject,
      sessionId,
      Number((claims['amr'] as { timestamp: number }[])[0]?.timestamp),
    ),
    renewal,
    startsRenewal: false,
  });
  expect((await kept.verify(token, 'factor-one', '123456')).ok).toBe(true);
  expect(await rowOf(sessionId)).toBeUndefined();
});

it.skipIf(serverUrl === undefined)(
  'the code step that asked to renew keeps the token for the trade, which adopts it with no refresh token from the page',
  async () => {
    const subject = await member();
    const sessionId = randomUUID();
    const claims = claimsFor(subject, { sessionId });
    const token = await signBearer({ ...claims });
    const provider = upgrading();
    const kept = keepingRefresh(provider, {
      database: world.db.app,
      businessId: world.alpha,
      presented: presentedOf(
        subject,
        sessionId,
        Number((claims['amr'] as { timestamp: number }[])[0]?.timestamp),
      ),
      renewal,
      startsRenewal: true,
    });
    const verified = await kept.verify(token, 'factor-one', '123456');
    const stepped = verified.ok ? verified.value.accessToken : '';
    expect(await rowOf(sessionId)).toMatchObject({
      adopted: false,
      refresh_token: provider.issued[0],
    });

    // A token that is not the kept one is not adopted: today's cookie.
    const other = await trade(token, { renewable: true, businessKey: 'alpha' });
    expect(other.body).not.toHaveProperty('renewable');

    const traded = await trade(stepped, { renewable: true, businessKey: 'alpha' });
    expect(traded.status, traded.text).toBe(200);
    expect(traded.body['renewable']).toBe(true);
    expect(traded.text).not.toContain(provider.issued[0] ?? 'none');
    expect(await rowOf(sessionId)).toMatchObject({ adopted: true });
  },
);

it.skipIf(serverUrl === undefined)(
  'a renewal between a step-up and its trade hands the cookie no token of the step-up, and the trade still adopts it',
  async () => {
    const session = await adopted();
    const stepped = await stepUp(session);
    const early = await renew(session.token);
    expect(early.code, early.text).toBe('AUTH_SESSION_EXPIRED');
    expect(renewedToken(early)).toBeUndefined();
    // The provider was asked once and its pair kept, so the session's refresh chain goes on.
    expect(asked).toHaveLength(1);
    expect((await renew(session.token)).code).toBe('AUTH_SESSION_EXPIRED');
    expect(asked).toHaveLength(1);
    expect(replays()).toBe(0);
    expect(await ended(session.sessionId)).toBe(false);

    const traded = await trade(stepped, { renewable: true, businessKey: 'alpha' });
    expect(traded.status, traded.text).toBe(200);
    expect(traded.body['renewable']).toBe(true);
    expect(await servedTo(stepped)).toBe('ok');
  },
);

it.skipIf(serverUrl === undefined)(
  'the token a step-up’s trade replaced never renews again, asks nothing of the provider and ends nothing',
  async () => {
    const session = await adopted();
    const stepped = await stepUp(session);
    expect((await trade(stepped, { renewable: true, businessKey: 'alpha' })).status).toBe(200);

    const late = await renew(session.token);
    expect(late.code, late.text).toBe('AUTH_SESSION_EXPIRED');
    expect(renewedToken(late)).toBeUndefined();
    expect(late.text).not.toContain(stepped);
    expect(asked).toEqual([]);
    expect(replays()).toBe(0);
    expect(await ended(session.sessionId)).toBe(false);
    expect(await servedTo(stepped)).toBe('ok');
    expect((await renew(stepped)).status).toBe(200);
  },
);

it.skipIf(serverUrl === undefined)(
  'a late renewal answer that puts the replaced token back after the step-up’s trade is refused, not renewed past the step-up',
  async () => {
    const session = await adopted();
    // The renewal's answer is held back: its token has run out by the time it lands.
    mintFor(-30);
    const replaced = renewedToken(await renew(session.token)) ?? '';
    expect(replaced).not.toBe('');
    const stepped = await stepUp(session);
    expect((await trade(stepped, { renewable: true, businessKey: 'alpha' })).status).toBe(200);
    mintFor(600);
    const calls = asked.length;

    // The browser's cookie now holds the replaced token again, expired.
    const late = await renew(replaced, { inputSecondsAgo: 0 });
    expect(late.code, late.text).toBe('AUTH_SESSION_EXPIRED');
    expect(renewedToken(late)).toBeUndefined();
    expect(asked).toHaveLength(calls);
    expect(replays()).toBe(0);
    expect(await ended(session.sessionId)).toBe(false);
    expect(await servedTo(stepped)).toBe('ok');
  },
);

it.skipIf(serverUrl === undefined)(
  'a renewing session past 12 hours from its first sign-in trades its step-up token',
  async () => {
    const signedInAt = now() - 12 * 60 * 60 - 120;
    const session = await adopted({ signedInAt });
    const stepped = await stepUp(session);
    const traded = await trade(stepped, { renewable: true, businessKey: 'alpha' });
    expect(traded.status, traded.text).toBe(200);
    expect(traded.body['renewable']).toBe(true);
    expect(await servedTo(stepped)).toBe('ok');

    // A session nobody renews keeps the 12 hours, asked to renew or not.
    const subject = await member();
    const old = await signBearer({ ...claimsFor(subject, { signedInAt }) });
    expect((await trade(old, { renewable: true, businessKey: 'alpha' })).code).toBe(
      'AUTH_SESSION_EXPIRED',
    );
    expect((await trade(old)).code).toBe('AUTH_SESSION_EXPIRED');
  },
);
