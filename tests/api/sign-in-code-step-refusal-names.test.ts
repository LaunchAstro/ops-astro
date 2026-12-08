// SPDX-License-Identifier: AGPL-3.0-only
//
// The sign-in code step answers a refusal that is not about the login's
// standing as the second-factor act made it: its code, its names and its fixes,
// in the one refusal shape. Standing refusals still fold into the one
// wrong-password answer (sign-in-code-step.test.ts).

import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { providerRefusal } from '../../packages/core-commands/src/commands/account-factor-provider.ts';
import { statusOf } from '../../packages/core-records/src/register.ts';
import { personPath, serverUrl } from '../acceptance/world.ts';
import {
  answerWith,
  api,
  ended,
  endingsBackdated,
  json,
  memberIn,
  post,
  tokenFor,
  useSignInWorld,
  type Reply,
} from './sign-in-world.ts';

useSignInWorld('signinnames');

/** A member of alpha whose login holds a verified factor, made through the real routes. */
async function withVerifiedFactor(): Promise<string> {
  const subject = `names-${randomUUID()}`;
  await memberIn('alpha', subject);
  const token = await tokenFor(subject);
  const account = async (name: string, body: unknown): Promise<number> =>
    (
      await api.fetch(
        new Request(`http://api.test${personPath('alpha', `/account/factor/${name}`)}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
          body: JSON.stringify(body),
        }),
      )
    ).status;
  expect(await account('enrol', {})).toBe(200);
  expect(await account('verify', { code: '123456' })).toBe(200);
  await endingsBackdated(subject);
  return subject;
}

/** The provider's verify answer, and the refusal the second-factor act makes of it. */
const ANSWERS: readonly (readonly [string, Reply, ReturnType<typeof providerRefusal>])[] = [
  [
    'a verify answer that is not a session',
    json(200, { nothing: true }),
    providerRefusal('malformed', 'code'),
  ],
  [
    'a verify the provider failed',
    json(500, { msg: 'down' }),
    providerRefusal('unreachable', 'code'),
  ],
  // Control: a wrong code is refused with no names, so the match is with the act's refusal.
  [
    'a wrong code',
    json(422, { code: 'mfa_verification_failed' }),
    providerRefusal('refused', 'code'),
  ],
];

describe.skipIf(serverUrl === undefined)('sign-in: the code step', () => {
  it('the provider faults carry their names, and the wrong code none', () => {
    // Without names on the faults, the cases below would prove nothing.
    expect(ANSWERS.map(([, , refusal]) => refusal.names)).toEqual([
      ['malformed'],
      ['unreachable'],
      [],
    ]);
  });

  it.each(ANSWERS)(
    'a refusal that is not about standing leaves the code step as the act made it, names and all: %s',
    async (label, reply, refusal) => {
      const subject = await withVerifiedFactor();
      const session = randomUUID();
      answerWith({ 'POST /factors/factor-one/verify': reply });
      const answer = await post('factor', await tokenFor(subject, session), { code: '123456' });
      expect(answer.status, label).toBe(statusOf(refusal.code));
      expect(answer.text, label).toBe(
        JSON.stringify({
          refused: true,
          code: refusal.code,
          names: refusal.names,
          fixes: refusal.fixes,
        }),
      );
      expect(answer.setCookie, label).toBeNull();
      expect(answer.text, label).not.toMatch(/alpha|bravo|accessToken/u);
      // Nothing about the login's standing changed, so the sign-in is not ended.
      expect(await ended(session), label).toBe(false);
    },
  );
});
