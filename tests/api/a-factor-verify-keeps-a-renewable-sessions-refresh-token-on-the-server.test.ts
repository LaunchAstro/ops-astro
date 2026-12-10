// SPDX-License-Identifier: AGPL-3.0-only
//
// A factor verify swaps the session's refresh token at the provider. For a
// session kept for renewal the server keeps the new one, and the verify's new
// access token waits as pending until the page trades it for the cookie; a
// verify on a session nobody kept keeps nothing, unless it is the code step
// that asked to renew. A renewal meanwhile keeps the pending token; the token
// the trade replaced renews at the provider, even after a late answer put it
// back in the browser, and is never handed the step-up's; when the answer to
// that renewal is lost, the same token asks again and gets its new token. No
// answer that leaves carries a refresh token: the account verify's answer is
// shaped without it.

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
  read,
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
  'a renewal between a step-up and its trade keeps the step-up token for the trade',
  async () => {
    const session = await adopted();
    const stepped = await stepUp(session);
    const rotated = renewedToken(await renew(session.token)) ?? '';
    expect(rotated).not.toBe('');
    expect(asked).toHaveLength(1);

    const traded = await trade(stepped, { renewable: true, businessKey: 'alpha' });
    expect(traded.status, traded.text).toBe(200);
    expect(traded.body['renewable']).toBe(true);
    expect(await servedTo(stepped)).toBe('ok');
  },
);

it.skipIf(serverUrl === undefined)(
  'the token a step-up’s trade replaced renews at the provider, and is never handed the step-up token',
  async () => {
    const session = await adopted();
    const stepped = await stepUp(session);
    expect((await trade(stepped, { renewable: true, businessKey: 'alpha' })).status).toBe(200);

    const late = await renew(session.token);
    expect(late.status, late.text).toBe(200);
    const own = renewedToken(late) ?? '';
    expect(own).not.toBe('');
    expect(own).not.toBe(stepped);
    expect(late.text).not.toContain(stepped);
    expect(asked).toHaveLength(1);
    expect(await ended(session.sessionId)).toBe(false);
    expect(await servedTo(own)).toBe('ok');
  },
);

it.skipIf(serverUrl === undefined)(
  'a late renewal answer that puts the replaced token back after the step-up’s trade still renews once it expires',
  async () => {
    const session = await adopted();
    // The renewal's answer is held back: its token, A1, has run out by the time it lands.
    mintFor(-30);
    const replaced = renewedToken(await renew(session.token)) ?? '';
    expect(replaced).not.toBe('');
    const stepped = await stepUp(session);
    expect((await trade(stepped, { renewable: true, businessKey: 'alpha' })).status).toBe(200);

    // The browser's cookie now holds A1 again, expired.
    expect((await read(replaced)).code).toBe('AUTH_SESSION_EXPIRED');
    mintFor(600);
    const recovered = await renew(replaced, { inputSecondsAgo: 0 });
    expect(recovered.status, recovered.text).toBe(200);
    const next = renewedToken(recovered) ?? '';
    expect(next).not.toBe('');
    expect(next).not.toBe(stepped);
    expect(await servedTo(next)).toBe('ok');
    expect(await ended(session.sessionId)).toBe(false);
  },
);

it.skipIf(serverUrl === undefined)(
  'a replaced token whose renewal answer was lost asks again and gets that renewal’s token, never the step-up’s',
  async () => {
    const session = await adopted();
    mintFor(-30);
    const replaced = renewedToken(await renew(session.token)) ?? '';
    const stepped = await stepUp(session);
    expect((await trade(stepped, { renewable: true, businessKey: 'alpha' })).status).toBe(200);
    mintFor(600);
    const lost = renewedToken(await renew(replaced)) ?? '';
    expect(lost).not.toBe('');
    const calls = asked.length;

    // The answer never reached the browser: its cookie still holds the replaced token.
    const again = await renew(replaced);
    expect(again.status, again.text).toBe(200);
    expect(renewedToken(again)).toBe(lost);
    expect(again.text).not.toContain(stepped);
    expect(asked).toHaveLength(calls);
    expect(replays()).toBe(0);
    expect(await servedTo(lost)).toBe('ok');

    // The step-up's trade answer landing late is handed the same token.
    expect(renewedToken(await renew(stepped))).toBe(lost);
    expect(replays()).toBe(0);
    expect(await ended(session.sessionId)).toBe(false);
  },
);

it.skipIf(serverUrl === undefined)(
  'once the recovered token renews, the token it recovered for is an old copy',
  async () => {
    const session = await adopted();
    mintFor(-30);
    const replaced = renewedToken(await renew(session.token)) ?? '';
    const stepped = await stepUp(session);
    expect((await trade(stepped, { renewable: true, businessKey: 'alpha' })).status).toBe(200);
    // Ten minutes left: the recovered token rotates at its own next renewal.
    mintFor(600);
    const recovered = renewedToken(await renew(replaced)) ?? '';
    expect(renewedToken(await renew(recovered))).not.toBe(recovered);

    signals.length = 0;
    expect((await renew(replaced)).code).toBe('AUTH_SESSION_EXPIRED');
    expect(replays()).toBe(1);
    expect((await renew(session.token)).code).toBe('AUTH_SESSION_EXPIRED');
    expect(replays()).toBe(2);
    expect(await ended(session.sessionId)).toBe(false);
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
