// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant isolation: #1734 an accepted invitation's owed login is made at the provider by the endings loop: made is done, another id's address is held, a fault stays owed until its claim lapses, two settles ask once, a late answer never changes a stamped row, and one business never settles another's
//
// #1734: an accepted invitation owes its login to the provider
// (`login_provisions`, written by the accept); the endings loop, which alone
// holds the provider's admin key, settles it. The provider is asked to make
// the login under the subject the accept wrote, with the invitation's
// address, outside any transaction; its answer is stamped while the row is
// still owed. Made is done, the address under another id is held, a fault
// stays owed. A row is claimed before its call, so two settles at once ask
// once, and a late answer never changes a row another settle stamped. Each
// business is settled under its own tenancy, and one never reads another's.

import { describe, expect, it } from 'vitest';
import { retryOwedSteps } from '../../apps/endings/pass.ts';
import {
  acceptInvitation,
  settleLoginProvisions,
  type LoginProvider,
  type ProviderAnswer,
} from '../../packages/core-commands/src/index.ts';
import { connect, type BusinessId } from '../../packages/core-records/src/index.ts';
import { c, noDatabase, useInvitationWorld, w } from './c39-t-world.ts';
import { invited, one } from './enrolment-accept-world.ts';

useInvitationWorld();

type Made = ProviderAnswer<'made' | 'taken'>;

const unused = async (): Promise<ProviderAnswer<void>> =>
  await Promise.resolve({ ok: false, fault: 'unreachable' });

/** A provider whose `createUser` answers in turn after `delayMs`, and what it was asked. */
function fake(answers: readonly Made[] = [], delayMs = 0) {
  const calls: { subject: string; email: string }[] = [];
  const provider: LoginProvider = {
    endSessions: unused,
    deactivate: unused,
    createUser: async (subject, email) => {
      calls.push({ subject, email });
      const answer = answers[calls.length - 1] ?? { ok: true, value: 'made' };
      await new Promise<void>((resolve) => {
        setTimeout(resolve, delayMs);
      });
      return answer;
    },
  };
  return { calls, provider };
}

/** An invitation in `business`, accepted: its owed row, the login's subject and the address. */
async function accepted(business: BusinessId = w.alpha) {
  const who = business === w.alpha ? c.admin : c.bravoAdmin;
  const sent = await invited(who, 'member', business);
  expect(await acceptInvitation(w.db.app, sent.token)).toStrictEqual({ ok: true });
  const row = await one<{ id: string; subject: string }>(
    `select p.id, l.subject from login_provisions p
       join logins l on l.business_id = p.business_id and l.id = p.login_id
      where p.invitation_id = $1`,
    [sent.id],
  );
  return { id: row.id, subject: row.subject, address: sent.address };
}

const stateOf = async (id: string): Promise<{ state: string; tries: number }> =>
  await one('select state, tries from login_provisions where id = $1', [id]);

const settle = async (
  provider: LoginProvider,
  only: readonly string[],
  options: { claimSeconds?: number; business?: BusinessId; database?: typeof w.db.app } = {},
) =>
  await settleLoginProvisions(options.database ?? w.db.app, options.business ?? w.alpha, provider, {
    only,
    ...(options.claimSeconds === undefined ? {} : { claimSeconds: options.claimSeconds }),
  });

async function madeIsDoneAndAskedOnce(): Promise<void> {
  const owed = await accepted();
  const { calls, provider } = fake();
  expect(await settle(provider, [owed.id])).toMatchObject({ attempted: 1, settled: 1, owed: 0 });
  expect(calls).toEqual([{ subject: owed.subject, email: owed.address }]);
  expect(await stateOf(owed.id)).toEqual({ state: 'done', tries: 1 });
  expect(await settle(provider, [owed.id], { claimSeconds: 0 })).toMatchObject({ attempted: 0 });
  expect(calls).toHaveLength(1);
}

async function takenIsHeld(): Promise<void> {
  const owed = await accepted();
  const { calls, provider } = fake([{ ok: true, value: 'taken' }]);
  expect(await settle(provider, [owed.id])).toMatchObject({ attempted: 1, settled: 0, owed: 0 });
  expect(await stateOf(owed.id)).toEqual({ state: 'held', tries: 1 });
  await settle(provider, [owed.id], { claimSeconds: 0 });
  expect(calls).toHaveLength(1);
}

async function faultStaysOwedUntilItsClaimLapses(): Promise<void> {
  const owed = await accepted();
  const { calls, provider } = fake([{ ok: false, fault: 'slow' }]);
  expect(await settle(provider, [owed.id])).toMatchObject({ settled: 0, owed: 1, faults: 1 });
  expect(await stateOf(owed.id)).toEqual({ state: 'owed', tries: 1 });
  // Inside the claim: not asked again.
  expect(await settle(provider, [owed.id])).toMatchObject({ attempted: 0, owed: 1 });
  // Past it: asked again, and made.
  expect(await settle(provider, [owed.id], { claimSeconds: 0 })).toMatchObject({ settled: 1 });
  expect(calls).toHaveLength(2);
  expect(await stateOf(owed.id)).toEqual({ state: 'done', tries: 2 });
}

async function twoSettlesAtOnceAskOnce(): Promise<void> {
  const owed = await accepted();
  const other = connect(w.db.appUrl);
  try {
    const { calls, provider } = fake([], 300);
    await Promise.all([
      settle(provider, [owed.id]),
      settle(provider, [owed.id], { database: other }),
    ]);
    expect(calls).toHaveLength(1);
    expect(await stateOf(owed.id)).toEqual({ state: 'done', tries: 1 });
  } finally {
    await other.close();
  }
}

/** A promise and the call that settles it, for ordering two connections by hand. */
function latch(): { readonly done: Promise<void>; readonly open: () => void } {
  const opened: (() => void)[] = [];
  const done = new Promise<void>((resolve) => {
    opened.push(resolve);
  });
  return {
    done,
    open: () => {
      for (const resolve of opened) resolve();
    },
  };
}

/** How long the holder keeps its lock while waiting for the settle to answer. */
const HOLD_MS = 10_000;

/**
 * Another settle's claim, held open on its own connection, is skipped and never
 * waited on: the claim reads its row `for update skip locked`. The holder keeps
 * its lock until the settle has answered, so a settle that waited for the lock
 * would still be pending when the hold runs out. Without the lock at all, the
 * settle would claim the row and ask the provider.
 */
async function aRowAnotherSettleHoldsIsSkipped(): Promise<void> {
  const owed = await accepted();
  const holder = connect(w.db.appUrl);
  try {
    const { calls, provider } = fake();
    const locked = latch();
    const released = latch();
    const holding = holder.withBusiness(w.alpha, async (tx) => {
      await tx.query('select id from public.login_provisions where id = $1 for update', [owed.id]);
      locked.open();
      await released.done;
      await tx.query(
        `update public.login_provisions set tries = tries + 1, updated_at = clock_timestamp()
          where id = $1`,
        [owed.id],
      );
    });
    await locked.done;
    const settling = settle(provider, [owed.id]);
    let whileHeld: 'answered' | 'still waiting';
    try {
      whileHeld = await Promise.race([
        settling.then(() => 'answered' as const),
        new Promise<'still waiting'>((resolve) => {
          setTimeout(() => {
            resolve('still waiting');
          }, HOLD_MS);
        }),
      ]);
    } finally {
      released.open();
    }
    await holding;
    expect(whileHeld).toBe('answered');
    expect(await settling).toMatchObject({ attempted: 0, settled: 0, owed: 1 });
    expect(calls).toHaveLength(0);
    expect(await stateOf(owed.id)).toEqual({ state: 'owed', tries: 1 });
  } finally {
    await holder.close();
  }
}

async function lateAnswerLeavesAStampedRow(): Promise<void> {
  const owed = await accepted();
  const late = fake([{ ok: true, value: 'taken' }], 2500);
  const lapsing = settle(late.provider, [owed.id], { claimSeconds: 1 });
  await new Promise<void>((resolve) => {
    setTimeout(resolve, 1300);
  });
  await settle(fake().provider, [owed.id], { claimSeconds: 1 });
  expect(await stateOf(owed.id)).toEqual({ state: 'done', tries: 2 });
  await lapsing;
  expect(late.calls).toHaveLength(1);
  expect(await stateOf(owed.id)).toEqual({ state: 'done', tries: 2 });
}

async function oneBusinessNeverSettlesAnother(): Promise<void> {
  const bravo = await accepted(w.bravo);
  const { calls, provider } = fake();
  // Alpha's settle, named bravo's row: it is not alpha's to read or claim.
  expect(await settle(provider, [bravo.id])).toMatchObject({ attempted: 0, owed: 0 });
  expect(calls).toHaveLength(0);
  expect(await stateOf(bravo.id)).toEqual({ state: 'owed', tries: 0 });
  expect(await settle(provider, [bravo.id], { business: w.bravo })).toMatchObject({ settled: 1 });
  expect(calls).toEqual([{ subject: bravo.subject, email: bravo.address }]);
}

async function endingsLoopSettlesEveryBusiness(): Promise<void> {
  const alpha = await accepted();
  const bravo = await accepted(w.bravo);
  const { calls, provider } = fake();
  await retryOwedSteps(w.db.admin, w.db.app, provider, 0);
  expect(calls).toEqual(
    expect.arrayContaining([
      { subject: alpha.subject, email: alpha.address },
      { subject: bravo.subject, email: bravo.address },
    ]),
  );
  expect(await stateOf(alpha.id)).toMatchObject({ state: 'done' });
  expect(await stateOf(bravo.id)).toMatchObject({ state: 'done' });
  const owed = await one<{ n: number }>(
    "select count(*)::int as n from login_provisions where state = 'owed'",
    [],
  );
  expect(owed.n).toBe(0);
}

describe.skipIf(noDatabase)("an accepted invitation's login is made at the provider", () => {
  it(
    "settle: made is done, under the accept's subject and address, asked once",
    madeIsDoneAndAskedOnce,
  );
  it('settle: the address under another id is held and never asked again', takenIsHeld);
  it(
    'settle: a fault stays owed and is asked again only once its claim lapses',
    faultStaysOwedUntilItsClaimLapses,
  );
  it(
    'settle: two settles at once, on two connections, ask the provider once',
    twoSettlesAtOnceAskOnce,
  );
  it(
    'settle: a row another settle holds is skipped, never waited on',
    aRowAnotherSettleHoldsIsSkipped,
  );
  it(
    'settle: an answer arriving after another settle stamped the row changes nothing',
    lateAnswerLeavesAStampedRow,
  );
  it(
    "settle: one business's settle never reads or claims another's row",
    oneBusinessNeverSettlesAnother,
  );
  it(
    "settle: the endings loop's pass settles every business's owed logins",
    endingsLoopSettlesEveryBusiness,
  );
});
