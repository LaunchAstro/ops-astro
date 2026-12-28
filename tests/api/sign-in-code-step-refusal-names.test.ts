// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite conformance isolation: the sign-in code step answers a second-factor refusal that is not about standing as its act made it, names and all (#2815)
//
// The sign-in code step answers a refusal that is not about the login's
// standing as the second-factor act made it: its code, its names and its fixes,
// in the one refusal shape. Standing refusals still fold into the one
// wrong-password answer (sign-in-code-step.test.ts).

import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { providerRefusal } from '../../packages/core-commands/src/commands/account-factor-provider.ts';
import {
  createQuotaGate,
  withQuotaScope,
  type QuotaLimits,
} from '../../packages/core-records/src/identity/quota.ts';
import { factorDigest } from '../../packages/core-records/src/identity/second-factor.ts';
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
  seen,
  useSignInWorld,
  world,
  type Posted,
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
      expectTheActs(answer, refusal, label);
      // Nothing about the login's standing changed, so the sign-in is not ended.
      expect(await ended(session), label).toBe(false);
    },
  );
});

describe.skipIf(serverUrl === undefined)('sign-in: the code step', () => {
  it('a factor list the provider refuses leaves the code step as the act made it, not as a wrong code', async () => {
    // A factor the login verified through another business (0064): its subject holds it, and
    // alpha, its one business, holds none, so the code is checked against the provider's list.
    const subject = `names-${randomUUID()}`;
    await memberIn('alpha', subject);
    await world.db.admin.execute(
      `insert into ops.second_factor_subjects (subject_digest, factor_digest, state)
       values ($1, $2, 'verified')`,
      [factorDigest(subject), factorDigest('factor-one')],
    );
    // One business, asked for its code: the lookup and the act are reached, not the two-business guard.
    expect((await post('business', await tokenFor(subject))).body).toEqual({ answer: 'code' });
    const session = randomUUID();
    // A 4xx with a JSON object body: the provider's no, not a malformed answer.
    answerWith({ 'GET /user': json(403, { msg: 'no' }) });
    const answer = await post('factor', await tokenFor(subject, session), { code: '123456' });
    expectTheActs(answer, providerRefusal('refused', 'answer'), 'a refused factor list');
    expect(seen.filter((each) => each.route === 'GET /user')).toHaveLength(1);
    expect(providerRefusal('refused', 'answer').names).toEqual(['refused']);
    expect(await ended(session)).toBe(false);
  });
});

describe.skipIf(serverUrl === undefined)('sign-in: the code step', () => {
  it('a quota refusal leaves the code step with its names', async () => {
    const subject = await withVerifiedFactor();
    const limits: QuotaLimits = {
      requests: { windowMs: 60_000, credential: 100, person: 1, business: 100 },
      concurrent: { credential: 16, person: 16, business: 128 },
      pageSize: { standard: 20, most: 100 },
    };
    // The gate as the server installs it around every request, its clock held still.
    const gate = createQuotaGate({ limits, now: () => 1_000_000 });
    const session = randomUUID();
    const token = await tokenFor(subject, session);
    // Control: the first call has room, so the gate is installed and the code opens.
    const first = await withQuotaScope(
      gate,
      async () => await post('factor', token, { code: '123456' }),
    );
    expect([first.status, Object.keys(first.body)]).toEqual([200, ['accessToken']]);
    const second = await withQuotaScope(
      gate,
      async () => await post('factor', token, { code: '123456' }),
    );
    // The refusal a gate of the same limits and clock gives a person over its window, got apart
    // from the sign-in: the code step must answer it as it is, names and all.
    const apart = createQuotaGate({ limits, now: () => 1_000_000 });
    const holders = { credential: 'c', person: 'p', business: 'b' };
    expect(apart.take(holders).ok).toBe(true);
    const over = apart.take(holders);
    if (over.ok) throw new Error('the gate apart admitted a person over its window');
    expect(over.refusal.names).toEqual(['requests', 'person']);
    expectTheActs(second, over.refusal, 'over the person quota');
    expect(await ended(session)).toBe(false);
  });
});

/** The answer is `refusal` on the wire, byte for byte, with nothing else about the sign-in. */
function expectTheActs(
  answer: Posted,
  refusal: ReturnType<typeof providerRefusal>,
  label: string,
): void {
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
}
