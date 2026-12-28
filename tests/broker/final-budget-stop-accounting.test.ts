// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: Final stops count open calls, reconcile real settlement after an envelope wait, and give back swept unsent calls once.
import { expect, it as vitestIt } from 'vitest';
import { catalogue, REPLAY_COMPOSE } from '../../packages/core-connectors/src/index.ts';
import {
  callModel,
  reserveModelCall,
  sweepModelCalls,
} from '../../packages/core-custody/src/index.ts';
import { codeOf, liveWork, seedSchedules } from '../runtime/schedules-harness.ts';
import {
  broker,
  call,
  caller,
  gated,
  noDatabase,
  requestFor,
  s,
  stepOf,
  useBrokerWorld,
} from './broker-world.ts';
import { pickupOf, spentWhole } from '../runtime/resume-sizing-world.ts';
import { observedRefusal } from '../../packages/core-runtime/src/budget-stop.ts';
import { calls, dispatched, heldAtEnvelope, resumeOnceBlocked } from './give-back-world.ts';

import { ended, finalAsk, money } from './final-budget-world.ts';

const it = noDatabase ? vitestIt.skip : vitestIt;
useBrokerWorld('finalaccounting');

it('a final stop releases an unsent call in the same transaction and a later sweep returns nothing twice', async () => {
  const work = await liveWork(s, 'final stop unsent', 900);
  await stepOf(work);
  const reserved = await s.db.app.withBusiness(
    s.business,
    async (tx) => await reserveModelCall(tx, caller(work), requestFor(work), broker),
  );
  expect(reserved.ok).toBe(true);
  await finalAsk(work);
  expect(await call(work)).toMatchObject({ ok: false, code: 'BUDGET_UNAVAILABLE' });
  expect(await money(work)).toEqual(ended(0));
  expect(await calls(work)).toMatchObject([{ state: 'released' }]);
  for (const pass of [1, 2]) {
    // eslint-disable-next-line no-await-in-loop
    await s.db.app.withBusiness(s.business, async (tx) => await sweepModelCalls(tx));
    // eslint-disable-next-line no-await-in-loop
    expect(await money(work), `sweep ${pass}`).toEqual(ended(0));
  }
  expect(await calls(work)).toMatchObject([{ state: 'released' }]);
});

it('a final stop counts a dispatched call at its maximum then its real answer gives back once', async () => {
  const work = await liveWork(s, 'final stop before answer', 900);
  const waiting = gated();
  const pending = call(work, {}, waiting.broker);
  try {
    await dispatched(work);
    await finalAsk(work);
    expect(await call(work)).toMatchObject({ ok: false, code: 'BUDGET_UNAVAILABLE' });
    expect(await money(work)).toEqual(ended(500));
  } finally {
    waiting.open();
  }
  expect(await pending).toMatchObject({ ok: false, code: 'LEASE_EXPIRED' });
  expect(await calls(work)).toMatchObject([{ state: 'settled', came_to: '100' }]);
  expect(await money(work)).toEqual(ended(100));
  expect((await call(work)).ok).toBe(false);
  expect(await money(work)).toEqual(ended(100));
});

it('a final stop behind real settlement reads its actual spend after the envelope wait', async () => {
  const work = await liveWork(s, 'final stop after settlement', 900);
  await stepOf(work);
  await finalAsk(work);
  const settling = heldAtEnvelope(s);
  const pending = callModel(settling.on.db.app, s.business, caller(work), requestFor(work), broker);
  const expensive = { ...REPLAY_COMPOSE, key: 'model.replay_final', maximumMinor: 900 };
  const stopping = { ...broker, operations: catalogue([expensive]) };
  try {
    await settling.reached;
    const stopped = call(work, { operation: expensive.key }, stopping);
    expect(await resumeOnceBlocked(s, settling.resume)).toBe(true);
    expect(await pending).toMatchObject({ ok: true });
    expect(await stopped).toMatchObject({ ok: false, code: 'BUDGET_UNAVAILABLE' });
    expect(await money(work)).toEqual({ ...ended(100), state: 'actual' });
    const [hold] = await s.db.admin.execute<{ actual: string }>(
      'select actual_minor::text as actual from public.reservations where business_id=$1 and id=$2',
      [s.business, work.decision['reservationId']],
    );
    expect(hold).toEqual({ actual: '100' });
  } finally {
    settling.resume();
    await pending;
    await settling.close();
  }
});

it('a final spent-hold pickup preserves classified money and repeated pickup raises no fourth ask', async () => {
  const work = await spentWhole('final pickup');
  await finalAsk(work);
  const before = await money(work);
  expect(codeOf(await pickupOf(work))).toBe('BUDGET_UNAVAILABLE');
  expect(await money(work)).toMatchObject({
    state: 'actual',
    held: 0,
    actual: 500,
    run: 'cancelled',
    asks: 3,
  });
  const after = await money(work);
  expect(before).toMatchObject({ state: 'actual', held: 0, actual: 500 });
  expect(codeOf(await pickupOf(work))).not.toBe('applied');
  expect(await money(work)).toEqual(after);
});

it('a final stop and unresolved-cost lookup leave another business untouched', async () => {
  const foreign = await seedSchedules(s.db, 'final foreign', 100_000);
  const theirs = await liveWork(foreign, 'foreign money remains', 400);
  const work = await liveWork(s, 'local final stop', 400);
  await stepOf(work);
  await finalAsk(work);
  const foreignRows = async () =>
    await s.db.admin.execute(
      `select r.state, e.held_minor::text, e.actual_minor::text, run.state as run,
            (select count(*)::int from public.alerts a where a.business_id=r.business_id) as alerts
       from public.reservations r
       join public.task_envelopes e on e.business_id=r.business_id and e.id=r.envelope_id
       join public.planned_runs run on run.business_id=r.business_id and run.id=r.run_id
      where r.business_id=$1 and r.id=$2`,
      [foreign.business, theirs.decision['reservationId']],
    );
  const before = await foreignRows();
  expect(before).toHaveLength(1);
  expect(
    await callModel(s.db.app, foreign.business, caller(work), requestFor(work), broker),
  ).toMatchObject({ ok: false, code: 'LEASE_NOT_OWNED', callId: null });
  expect(
    await s.db.app.withBusiness(
      foreign.business,
      async (tx) => await observedRefusal(tx, 'held', String(work.decision['reservationId'])),
    ),
  ).toBeNull();
  expect(await call(work)).toMatchObject({ ok: false, code: 'BUDGET_UNAVAILABLE' });
  expect(await money(work)).toEqual(ended(0));
  expect(await foreignRows()).toEqual(before);
});
