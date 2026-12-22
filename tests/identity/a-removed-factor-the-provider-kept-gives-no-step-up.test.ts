// SPDX-License-Identifier: AGPL-3.0-only
//
// #1435 (provider drift, #300). A second factor removed here whose removal the
// provider refused twice is reported orphaned and still stands at the
// provider, so a later sign-in with it carries aal2. The money step-up counts
// that factor only while the login has one verified on record: a removed
// factor passes no step-up, and a recorded one still does.
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { removeSecondFactor } from '../../packages/core-commands/src/commands/account-factor.ts';
import type { FactorProvider } from '../../packages/core-commands/src/commands/account-factor-provider.ts';
import { refuseStaleMoneyStep } from '../../packages/core-records/src/authority/step-up.ts';
import {
  bravo,
  callerFor,
  db,
  events,
  factorIn,
  namingProvider,
  openWorld,
  personIn,
  serverUrl,
} from './c59-factor-orphan-world.ts';

openWorld();

const MONEY = { collection: 'billing', action: 'write' } as const;

/** A team member's aal2 sign-in through `subject`'s login, its factor used five seconds ago. */
async function steppedUp(subject: string) {
  const [login] = await db.admin.execute<{ readonly id: string }>(
    'select id from public.logins where business_id = $1 and subject = $2',
    [bravo, subject],
  );
  const at = Math.floor(Date.now() / 1000) - 5;
  return {
    roleKey: 'member',
    loginId: login?.id ?? '',
    assurance: { level: 'aal2' as const, signedInAt: at, factorAt: at },
  };
}

/** What the money step-up says of that sign-in now. */
const moneyStep = async (subject: string) => {
  const standing = await steppedUp(subject);
  return await db.app.withBusiness(
    bravo,
    async (tx) => (await refuseStaleMoneyStep(tx, standing, MONEY, {}))?.code ?? 'fresh',
  );
};

describe.skipIf(serverUrl === undefined)('#1435 a removed factor and the money step-up', () => {
  it('a factor removed on record that the provider kept passes no money step-up', async () => {
    const subject = `sub-${randomUUID()}`;
    const person = await personIn(bravo, subject);
    await factorIn(person, subject, true);
    const { provider } = namingProvider();
    const refusing: FactorProvider = {
      ...provider,
      remove: async () => await Promise.resolve({ ok: false, fault: 'unreachable' }),
    };
    const before = (await events(bravo, 'account.factor_orphaned')).length;
    const removed = await removeSecondFactor(callerFor(subject), { code: '123456' }, refusing);
    expect({
      removed: 'removed' in removed ? removed.removed : removed,
      orphaned: (await events(bravo, 'account.factor_orphaned')).length - before,
      step: await moneyStep(subject),
    }).toStrictEqual({ removed: true, orphaned: 1, step: 'STEP_UP_REQUIRED' });
  });

  it('a factor verified on record still passes the money step-up', async () => {
    const subject = `sub-${randomUUID()}`;
    const person = await personIn(bravo, subject);
    await factorIn(person, subject, true);
    expect(await moneyStep(subject)).toBe('fresh');
  });

  it('a sign-in that names no login has no record to ask, and its factor does not count', async () => {
    const at = Math.floor(Date.now() / 1000) - 5;
    const standing = {
      roleKey: 'member',
      assurance: { level: 'aal2' as const, signedInAt: at, factorAt: at },
    };
    const code = await db.app.withBusiness(
      bravo,
      async (tx) => (await refuseStaleMoneyStep(tx, standing, MONEY, {}))?.code,
    );
    expect(code).toBe('STEP_UP_REQUIRED');
  });
});
