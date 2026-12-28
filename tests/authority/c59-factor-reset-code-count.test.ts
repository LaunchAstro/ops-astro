// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant isolation: the wrong-code count starts again at a reset of the login's own factor, and for nobody else
//
// C59: the wrong-code count is about the factor the login holds. A reset ends
// that factor, so codes sent before it no longer count: the member's new
// set-up completes with its first good code, as somebody who has lost their
// app has often tried some. Codes sent after it count as ever, one member's
// reset clears nobody else's, and without a reset the lock stands.

import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import {
  enrolSecondFactor,
  verifySecondFactor,
  type FactorCaller,
} from '../../packages/core-commands/src/commands/account-factor.ts';
import type { FactorProvider } from '../../packages/core-commands/src/commands/account-factor-provider.ts';
import { serverUrl } from '../acceptance/world.ts';
import type { Member } from '../commands/fixture.ts';
import {
  apiWith,
  harness,
  nowSeconds,
  outcome,
  useEndAccessWorld,
} from './c58-end-access-world.ts';
import { factorFake, memberWithFactor, reset } from './c59-factor-reset-world.ts';

useEndAccessWorld();

const GOOD = '123456';
const WRONG = '000000';
const OK = { status: 200, code: 'ok' };

/** A provider that proves `GOOD` alone, and counts the codes that reach it. */
function provider() {
  const asked: string[] = [];
  const done = Promise.resolve({ ok: true, value: undefined } as const);
  const calls: FactorProvider = {
    verifiedFactors: () => Promise.resolve({ ok: true, value: [] }),
    enrol: () =>
      Promise.resolve({
        ok: true,
        value: { factorId: randomUUID(), qrCode: 'data:image/svg+xml,', secret: 'S', uri: 'u' },
      }),
    verify: (_token, _factor, code) => {
      asked.push(code);
      return Promise.resolve(
        code === GOOD
          ? { ok: true, value: { accessToken: 'a', refreshToken: 'r', expiresIn: 3600 } }
          : { ok: false, fault: 'refused' },
      );
    },
    remove: () => done,
    signOut: () => done,
  };
  return { asked, calls };
}

/** The member at the code step, signed in just now with the password alone. */
const callerFor = (member: Member): FactorCaller => ({
  database: harness.world.db.app,
  businessId: harness.world.alpha,
  presented: {
    ...member.presented,
    assurance: { level: 'aal1', signedInAt: nowSeconds(), factorAt: null },
  },
  accessToken: 'aal1-access-token',
});

const codeOf = (answer: object): string => ('code' in answer ? String(answer.code) : 'served');

/** `codes` sent one after another: what each was answered. */
async function sent(
  member: Member,
  codes: readonly string[],
  to: FactorProvider,
): Promise<readonly string[]> {
  const answers: string[] = [];
  for (const code of codes) {
    // oxlint-disable-next-line no-await-in-loop -- one code after another
    answers.push(codeOf(await verifySecondFactor(callerFor(member), { code }, to)));
  }
  return answers;
}

const FIVE_WRONG = [WRONG, WRONG, WRONG, WRONG, WRONG];
const FIVE_REFUSED = FIVE_WRONG.map(() => 'SECOND_FACTOR_INVALID');

it.skipIf(serverUrl === undefined)(
  'C59: after a reset the new set-up completes with its first good code, though five wrong ones went before',
  async () => {
    const { person } = await memberWithFactor('xan');
    const { asked, calls } = provider();
    expect(await sent(person, [...FIVE_WRONG, GOOD], calls)).toEqual([
      ...FIVE_REFUSED,
      'SECOND_FACTOR_LOCKED',
    ]);
    expect(outcome(await reset(apiWith(factorFake().provider), person.personId))).toEqual(OK);
    expect(codeOf(await enrolSecondFactor(callerFor(person), calls))).toBe('served');
    expect(await sent(person, [GOOD], calls)).toEqual(['served']);
    expect(asked).toEqual([...FIVE_WRONG, GOOD]);
  },
);

it.skipIf(serverUrl === undefined)(
  'C59: after a reset five new wrong codes lock the new set-up as ever',
  async () => {
    const { person } = await memberWithFactor('yas');
    const { calls } = provider();
    await sent(person, FIVE_WRONG, calls);
    expect(outcome(await reset(apiWith(factorFake().provider), person.personId))).toEqual(OK);
    expect(codeOf(await enrolSecondFactor(callerFor(person), calls))).toBe('served');
    expect(await sent(person, [...FIVE_WRONG, GOOD], calls)).toEqual([
      ...FIVE_REFUSED,
      'SECOND_FACTOR_LOCKED',
    ]);
  },
);

it.skipIf(serverUrl === undefined)(
  "C59: one member's reset leaves another member's lock standing",
  async () => {
    const locked = await memberWithFactor('zed');
    const other = await memberWithFactor('abe');
    const { calls } = provider();
    await sent(locked.person, FIVE_WRONG, calls);
    expect(outcome(await reset(apiWith(factorFake().provider), other.person.personId))).toEqual(OK);
    expect(await sent(locked.person, [GOOD], calls)).toEqual(['SECOND_FACTOR_LOCKED']);
  },
);
