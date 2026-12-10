// SPDX-License-Identifier: AGPL-3.0-only
//
// A renewable sign-in has a fixed end as well as its idle one (the owner's
// ruling of 10 December 2026): 7 days from its first sign-in, however much it
// is used. Inside them the door serves it and the renewal renews it; one
// second past them the door refuses it and the renewal ends it for good,
// without asking the provider. The trade and the renewal tell the page when
// the 7 days end, so it can warn before they do.

import { expect, it } from 'vitest';
import { serverUrl } from '../acceptance/world.ts';
import { signBearer } from '../support/sign-in.ts';
import { ended, rowOf } from './renewal-rows.ts';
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

useRenewalWorld('renewalcap');

/** Seven days, in seconds. */
const CAP = 7 * 24 * 60 * 60;

it.skipIf(serverUrl === undefined)(
  'a session in use inside its 7 days is served and renews, and the answer says when they end',
  async () => {
    const signedInAt = now() - CAP + 600;
    const session = await adopted({ signedInAt });
    expect(await servedTo(session.token)).toBe('ok');
    const renewed = await renew(session.token, { inputSecondsAgo: 0 });
    expect(renewed.status, renewed.text).toBe(200);
    expect(asked).toHaveLength(1);
    expect(renewed.body['capEndsAt']).toBe(signedInAt + CAP);
  },
);

it.skipIf(serverUrl === undefined)(
  'a session in use one second past its 7 days is refused at the door, and its renewal ends it without asking the provider',
  async () => {
    const session = await adopted({ signedInAt: now() - CAP - 1 });
    expect((await read(session.token)).code).toBe('AUTH_SESSION_EXPIRED');
    const renewed = await renew(session.token, { inputSecondsAgo: 0 });
    expect(renewed.code).toBe('AUTH_SESSION_EXPIRED');
    expect(renewed.setCookies).toEqual([]);
    expect(asked).toEqual([]);
    expect(await ended(session.sessionId)).toBe(true);
    expect(await rowOf(session.sessionId)).toBeUndefined();
  },
);

it.skipIf(serverUrl === undefined)(
  'the trade that asks to renew answers when the 7 days end',
  async () => {
    const subject = await member();
    const signedInAt = now() - 3600;
    const claims = claimsFor(subject, { signedInAt });
    const token = await signBearer({ ...claims });
    const answer = await trade(token, {
      renewable: true,
      businessKey: 'alpha',
      refreshToken: issueRefresh(claims),
    });
    expect(answer.status, answer.text).toBe(200);
    expect(answer.body['capEndsAt']).toBe(signedInAt + CAP);
  },
);
