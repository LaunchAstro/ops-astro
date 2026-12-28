// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: A person's budget.record_outcome or budget.write_off after an unknown settlement's stop and before the recovery pass classifies its hold is refused LIABILITY_NOT_UNKNOWN with words naming the wait, moves nothing, and applies after the pass; every other LIABILITY_NOT_UNKNOWN reads as before.
//
// An unknown settlement's own stop ends the attempt, and its hold is
// classified only by the next recovery pass. A person who answers in that
// window is still refused `LIABILITY_NOT_UNKNOWN`, the money held whole, but
// the refusal now says the hold is not classified yet, what runs the pass and
// to read the task again after it. After the pass the same answer applies.
// Every other `LIABILITY_NOT_UNKNOWN` (here, work with no unknown stop) reads
// as before.

import { randomUUID } from 'node:crypto';
import { beforeAll, expect, it as vitestIt } from 'vitest';
import { recoverDeployment } from '../../apps/api/recovery-entry.ts';
import { WAIT_REASON } from '../../packages/core-runtime/src/recovery/unclassified.ts';
import {
  appliedDetail,
  asPerson,
  codeOf,
  liveWork,
  type Work,
} from '../runtime/schedules-harness.ts';
import { openBilling } from '../runtime/t3d1-harness.ts';
import { call, noDatabase, s, useBrokerWorld, world } from './broker-world.ts';
import { moneyOf, one } from './budget-answers-world.ts';

const it = noDatabase ? vitestIt.skip : vitestIt;

useBrokerWorld('unclassifiedwait');
// Budget permission for the decider, as a person's answer needs.
beforeAll(async () => {
  if (!noDatabase) await openBilling(s);
});

const resolve = async (key: string): Promise<string | undefined> =>
  await Promise.resolve(key === 'home' ? s.business : undefined);

const runOf = async (work: Work): Promise<string> =>
  (
    await one<{ run_id: string }>(`select run_id from public.leases where id = $1`, [
      work.picked['leaseId'],
    ])
  ).run_id;

type Answer = 'budget.record_outcome' | 'budget.write_off';

const answer = async (command: Answer, work: Work) =>
  await asPerson(s, {
    command,
    operationId: randomUUID(),
    recordId: work.taskId,
    attemptId: work.decision['attemptId'],
    ...(command === 'budget.record_outcome'
      ? { outcome: 'nothing_happened' }
      : { amountMinor: 0, reason: 'The provider shows no charge for the held call.' }),
  });

/** Work whose second call settled unknown: its stop is recorded, the pass has not run. */
const stoppedUnknown = async (title: string): Promise<Work> => {
  const work = await liveWork(s, `${title} ${randomUUID()}`, 2_000);
  world.provider.mode('answer');
  expect(await call(work)).toMatchObject({ ok: true, actualMinor: 100 });
  world.provider.mode('costly');
  expect(await call(work)).toMatchObject({ ok: false, code: 'LIABILITY_UNKNOWN' });
  world.provider.mode('answer');
  return work;
};

for (const command of ['budget.record_outcome', 'budget.write_off'] as const) {
  it(`${command} before the pass names the wait, and applies after it`, async () => {
    const work = await stoppedUnknown(`wait ${command}`);
    const runId = await runOf(work);
    expect(await moneyOf(runId), 'setup: the hold is still held whole').toMatchObject({
      reservation: 'held',
    });

    const early = await answer(command, work);
    expect(codeOf(early)).toBe('LIABILITY_NOT_UNKNOWN');
    const words = JSON.stringify(early);
    expect(words).toContain(WAIT_REASON);
    expect(words).toContain('recovery pass');
    expect(words).toContain('Read the task again after it');
    expect(words).not.toContain('already settled or never was unknown');
    expect(await moneyOf(runId), 'nothing moved').toMatchObject({ reservation: 'held' });

    expect(await recoverDeployment(s.db.app, resolve, ['home'])).toMatchObject({ ok: true });
    appliedDetail(await answer(command, work), command);
  });

  it(`${command} on work with no unknown stop reads as before`, async () => {
    const work = await liveWork(s, `no unknown ${command} ${randomUUID()}`, 2_000);
    world.provider.mode('answer');
    expect(await call(work)).toMatchObject({ ok: true, actualMinor: 100 });

    const refused = await answer(command, work);
    expect(codeOf(refused)).toBe('LIABILITY_NOT_UNKNOWN');
    const words = JSON.stringify(refused);
    expect(words).toContain('already settled or never was unknown');
    expect(words).not.toContain(WAIT_REASON);
  });
}
