// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: run.end ANSWER_LOST or CALL_LIMIT_REACHED is judged by the attempt's records: a call still dispatched records unknown_provider_outcome / OPEN_CALL_AT_STOP with CALL_LIMIT_REACHED kept as cause, ANSWER_LOST (itself unknown) leaving none, and the work retired; with nothing open CALL_LIMIT_REACHED needs the attempt's latest call settled and ANSWER_LOST any settled call, after which the sweep starts no new attempt; otherwise the end is refused and writes nothing.
//
// The worker's `run.end ANSWER_LOST` or `CALL_LIMIT_REACHED` is a claim about
// its calls, and the server judges it by the attempt's own records (design R1,
// R2 "Precedence at the stop").
//
// A call still dispatched at the end decides the stop: the attempt records
// `unknown_provider_outcome / OPEN_CALL_AT_STOP`, the work is retired, and the
// late answer still settles. A claimed call limit is kept as the stop cause; a
// lost answer is itself unknown, which the table takes as no cause. Never
// a refusal that leaves the attempt live with no outcome for the sweep to call
// `lease_lost` while the first answer may have acted.
//
// With nothing open, a call limit needs the attempt's latest call settled: a
// settled call followed by a hold never sent proves no limit, so the end is
// refused `TRANSITION_NOT_PERMITTED`, nothing is written and the lease stays
// live. A lost answer needs any settled call: refused there, the lease would
// run out and the sweep start the step again, its settled turns paid twice. So
// it is recorded as itself, the unsent hold goes back, and no new attempt
// starts. With no call settled or open nothing went out, and it is refused.

import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { expect, it as vitestIt } from 'vitest';
import { auditAs } from '../../packages/core-commands/src/commands/model-call.ts';
import { catalogue, REPLAY_COMPOSE } from '../../packages/core-connectors/src/index.ts';
import {
  reserveModelCall,
  type Broker,
  type Custody,
} from '../../packages/core-custody/src/index.ts';
import { asAgent, codeOf, liveWork, racer, rows, type Work } from '../runtime/schedules-harness.ts';
import { attemptsOf } from './agent-drop-world.ts';
import { attemptOfLease } from './run-outcomes-read.ts';
import {
  authorityOf,
  brokerOver,
  callsOf,
  door,
  modelCall,
  named,
  noDatabase,
  outcomesOf,
  restartAndAdvance,
  runEnd,
  s,
  shapeOf,
  useStopWorld,
  world,
} from './run-stop-world.ts';

/** Every case needs the database; without one the file is skipped. */
const it = noDatabase ? vitestIt.skip : vitestIt;

useStopWorld('runendlatest');

/** Each claim, and the stop cause its row keeps when an open call decides the stop. */
const CLAIMS = [
  { claim: 'ANSWER_LOST', cause: null, kept: 'no cause' },
  { claim: 'CALL_LIMIT_REACHED', cause: 'CALL_LIMIT_REACHED', kept: 'the claim as cause' },
] as const;

const fresh = async (what: string): Promise<Work> =>
  await liveWork(s, `run end latest ${what} ${randomUUID()}`, 2_000);

/** Poll until the work has a call custody is holding, sent and unanswered. */
async function dispatchedOn(work: Work): Promise<string> {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    // Polling is sequential by definition.
    // eslint-disable-next-line no-await-in-loop
    const open = (await callsOf(work)).find((row) => row.state === 'dispatched');
    if (open !== undefined) return open.id;
    // eslint-disable-next-line no-await-in-loop
    await sleep(25);
  }
  throw new Error('no call was ever dispatched: the schedule was not established');
}

/** Custody waiting at a gate before it dispatches for real, until `open`. */
function gatedCustody(base: Custody = world.custody): {
  readonly custody: Custody;
  readonly open: () => void;
} {
  let release: (() => void) | undefined;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  return {
    custody: {
      ...base,
      dispatch: async (...args: Parameters<Custody['dispatch']>) => {
        await gate;
        return await base.dispatch(...args);
      },
    },
    open: () => release?.(),
  };
}

let unsentHolds = 0;

/** A hold the worker took through the real broker and never sent, the attempt's latest call. */
async function reserveUnsent(work: Work): Promise<string> {
  unsentHolds += 1;
  const operation = { ...REPLAY_COMPOSE, key: `model.replay_latest_${String(unsentHolds)}` };
  const leaseId = String(work.picked['leaseId']);
  const { attemptId } = await attemptOfLease(s.db.admin, s.business, leaseId);
  const [step] = await rows<{ step_id: string }>(
    s,
    'select step_id::text as step_id from public.attempts where id = $1',
    [attemptId],
  );
  const broker: Broker = {
    ...brokerOver(),
    operations: catalogue([operation]),
    audit: auditAs(s.agentActorId),
  };
  const held = await s.db.app.withBusiness(
    s.business,
    async (tx) =>
      await reserveModelCall(
        tx,
        {
          actorId: s.agentActorId,
          delegationId: String(work.picked['delegationId']),
          attendedByPersonId: null,
        },
        {
          leaseId,
          fence: Number(work.picked['fence']),
          stepId: String(step?.step_id),
          operation: operation.key,
          fields: [{ name: 'tone', from: { recordId: work.taskId, key: 'title' } }],
        },
        broker,
      ),
  );
  if (!held.ok) throw new Error(`setup: the unsent hold was refused ${held.code}`);
  return held.reserved.callId;
}

for (const { claim, cause, kept } of CLAIMS) {
  it(`${claim} while a call is dispatched records OPEN_CALL_AT_STOP with ${kept}`, async () => {
    const work = await fresh(`${claim} open`);
    world.provider.mode('answer');
    const gate = gatedCustody();
    const callDb = racer(s);
    const pending = modelCall(work, door(callDb, brokerOver(gate.custody)));
    try {
      const dispatchedId = await dispatchedOn(work);

      const ended = await runEnd(work, claim);
      expect(ended.body['code'], JSON.stringify(ended.body)).toBe('RUN_ENDED');
      expect(shapeOf(await outcomesOf(work)), 'the open call decides the row').toEqual([
        named('unknown_provider_outcome', 'OPEN_CALL_AT_STOP', cause),
      ]);
      expect(await authorityOf(work), 'the stop retires the work').toMatchObject({
        lease: 'released',
        cause: 'work_retired',
      });

      gate.open();
      await pending;
      const calls = new Map((await callsOf(work)).map((row) => [row.id, row]));
      expect(calls.get(dispatchedId), 'the late answer still settles').toMatchObject({
        state: 'settled',
      });
      expect(shapeOf(await outcomesOf(work)), 'the row never changes').toEqual([
        named('unknown_provider_outcome', 'OPEN_CALL_AT_STOP', cause),
      ]);
    } finally {
      gate.open();
      await Promise.allSettled([pending]);
      await callDb.close();
    }
  });
}

/** A settled call, then a hold the worker took and never sent. */
async function settledThenUnsent(what: string): Promise<Work> {
  const work = await fresh(what);
  world.provider.mode('answer');
  await modelCall(work);
  await reserveUnsent(work);
  expect(
    (await callsOf(work)).map((row) => row.state),
    'setup: settled, then a hold never sent',
  ).toEqual(['settled', 'reserved']);
  return work;
}

async function refusedWritingNothing(work: Work, claim: string): Promise<void> {
  const before = await callsOf(work);
  const ended = await runEnd(work, claim);
  expect(ended.body['code'], JSON.stringify(ended.body)).toBe('TRANSITION_NOT_PERMITTED');
  expect(await outcomesOf(work)).toEqual([]);
  expect(await callsOf(work)).toEqual(before);
  expect(await authorityOf(work)).toMatchObject({ lease: 'live' });
}

it('CALL_LIMIT_REACHED after a settled call and a later hold never sent is refused and writes nothing', async () => {
  await refusedWritingNothing(await settledThenUnsent('limit unsent latest'), 'CALL_LIMIT_REACHED');
});

it('ANSWER_LOST after a settled call and a later hold never sent is recorded, and the sweep starts no new attempt', async () => {
  const work = await settledThenUnsent('answer lost unsent latest');
  const ended = await runEnd(work, 'ANSWER_LOST');
  const stopped = await outcomesOf(work);
  await restartAndAdvance(work);

  expect(
    (await attemptsOf(work.taskId)).map((one) => one['run_outcome']),
    'the attempt that stopped, and no other',
  ).toEqual(['unknown_provider_outcome']);
  expect(ended.body['code'], JSON.stringify(ended.body)).toBe('RUN_ENDED');
  expect(shapeOf(stopped)).toEqual([named('unknown_provider_outcome', 'ANSWER_LOST')]);
  expect(await outcomesOf(work), 'the row never changes').toEqual(stopped);
  expect(await authorityOf(work)).toMatchObject({ lease: 'released', cause: 'work_retired' });
  expect(
    (await callsOf(work)).map((row) => row.state),
    'the unsent hold went back',
  ).toEqual(['settled', 'released']);
  const again = await asAgent(s, {
    command: 'task.pickup',
    operationId: randomUUID(),
    reservationId: work.decision['reservationId'],
    leaseSeconds: 600,
  });
  expect(codeOf(again), 'only a person starts it again').toBe('RESERVATION_NOT_CLAIMABLE');
});

it('ANSWER_LOST with only a hold never sent is refused and writes nothing', async () => {
  const work = await fresh('answer lost, nothing sent');
  await reserveUnsent(work);
  await refusedWritingNothing(work, 'ANSWER_LOST');
});

it('ANSWER_LOST with the latest call settled records the claim as itself', async () => {
  const work = await fresh('answer lost settled');
  world.provider.mode('answer');
  await modelCall(work);
  await modelCall(work);
  expect(
    (await callsOf(work)).map((row) => row.state),
    'setup: two settled calls',
  ).toEqual(['settled', 'settled']);

  const ended = await runEnd(work, 'ANSWER_LOST');
  expect(ended.body['code'], JSON.stringify(ended.body)).toBe('RUN_ENDED');
  expect(shapeOf(await outcomesOf(work))).toEqual([
    named('unknown_provider_outcome', 'ANSWER_LOST'),
  ]);
  expect(await authorityOf(work)).toMatchObject({ lease: 'released', cause: 'work_retired' });
});
