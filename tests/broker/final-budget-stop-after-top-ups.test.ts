// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: Three real stops, top-ups and replacement pickups precede the terminal reserve or pickup stop; exact totals prove spend is counted once.
import { expect, it as vitestIt } from 'vitest';
import { catalogue, REPLAY_COMPOSE } from '../../packages/core-connectors/src/index.ts';
import {
  reserveModelCall,
  sweepModelCalls,
  type Broker,
} from '../../packages/core-custody/src/index.ts';
import { topUpAtBudgetStop } from '../../packages/core-runtime/src/index.ts';
import { codeOf, liveWork, pickup, type Work } from '../runtime/schedules-harness.ts';
import { pickupOf, revoke } from '../runtime/resume-sizing-world.ts';
import { as, moneyOf, one, people, setThreshold, usePeople } from './budget-answers-world.ts';
import {
  broker,
  call,
  caller,
  noDatabase,
  requestFor,
  s,
  stepOf,
  useBrokerWorld,
  world,
} from './broker-world.ts';

const it = noDatabase ? vitestIt.skip : vitestIt;
useBrokerWorld('finaltopups');
usePeople();

async function stopTopUpAndPickUp(
  work: Work,
  runId: string,
  number: number,
  small: Broker,
): Promise<Work> {
  expect(await call(work, {}, small)).toMatchObject({ ok: true });
  expect(await call(work, {}, small)).toMatchObject({ ok: false, code: 'BUDGET_UNAVAILABLE' });
  expect(
    await s.db.app.withBusiness(
      s.business,
      async (tx) =>
        await topUpAtBudgetStop(tx, {
          ...as(people.approver, runId),
          amountMinor: 100,
          currency: 'AUD',
        }),
    ),
  ).toMatchObject({ ok: true, value: { state: 'applied' } });
  expect(await moneyOf(runId)).toMatchObject({
    envelope_actual: String(number * 100),
    envelope_held: '100',
    asks: number,
    answers: number,
  });
  const previous = work.decision['reservationId'];
  const picked = await pickup(s, previous);
  expect(picked['reservationId']).not.toBe(previous);
  return {
    ...work,
    picked,
    decision: { ...work.decision, reservationId: picked['reservationId'] },
  };
}

it.each(['settled', 'unsent', 'pickup'] as const)(
  'the final %s stop after three real top-ups counts each call once',
  async (last) => {
    await setThreshold(500);
    let work: Work = await liveWork(s, `final topups ${last}`, 100);
    const small = { ...broker, operations: catalogue([{ ...REPLAY_COMPOSE, maximumMinor: 100 }]) };
    world.provider.mode('answer');
    const { run_id: runId } = await one<{ run_id: string }>(
      'select run_id from public.reservations where id=$1',
      [work.decision['reservationId']],
    );
    for (const number of [1, 2, 3]) {
      // Each answer and pickup depends on the preceding stop.
      // eslint-disable-next-line no-await-in-loop
      work = await stopTopUpAndPickUp(work, runId, number, small);
    }
    if (last === 'unsent') {
      await stepOf(work);
      expect(
        await s.db.app.withBusiness(
          s.business,
          async (tx) => await reserveModelCall(tx, caller(work), requestFor(work), small),
        ),
      ).toMatchObject({ ok: true });
    } else {
      expect(await call(work, {}, small)).toMatchObject({ ok: true });
    }
    if (last === 'pickup') {
      await revoke(work);
      expect(codeOf(await pickupOf(work))).toBe('BUDGET_UNAVAILABLE');
    } else {
      expect(await call(work, {}, small)).toMatchObject({ ok: false, code: 'BUDGET_UNAVAILABLE' });
    }
    const expected = {
      run: 'cancelled',
      envelope_held: '0',
      envelope_actual: last === 'unsent' ? '300' : '400',
      asks: 3,
      answers: 3,
    };
    expect(await moneyOf(runId)).toMatchObject(expected);
    await s.db.app.withBusiness(s.business, async (tx) => await sweepModelCalls(tx));
    expect(await moneyOf(runId)).toMatchObject(expected);
    expect(codeOf(await pickupOf(work))).not.toBe('applied');
    expect(await moneyOf(runId)).toMatchObject(expected);
  },
);
