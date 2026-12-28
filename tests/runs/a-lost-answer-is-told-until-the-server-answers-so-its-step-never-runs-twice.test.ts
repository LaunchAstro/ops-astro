// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: #2132: a worker whose turn's answer and whose run.end both go unanswered keeps the work and tells the stop again, sending only run.end, until RUN_ENDED or a refusal answers it; the attempt's one outcome is then ANSWER_LOST (or OPEN_CALL_AT_STOP beside an open call) and the sweep starts no new attempt, so no turn is paid and no Docs page made twice; with no turn sent the stop is refused and the sweep's new attempt runs.
//
// #2132: the worker loses the answer of a turn the server settled, and its
// `run.end` gets no answer either. The shipped worker computes an accepted
// plan with the shipped agent runner: its first turn makes a Docs page, its
// second turn's answer is lost. If the worker let the work go untold, the
// lease would run out as `lease_lost`, and the sweep would start the step
// again as a new attempt: the turns paid twice, the page made twice.
//
// So a stop with no answer keeps the work, and the next pass tells it again,
// sending only `run.end`. `RUN_ENDED` and a refusal that judged it are answers;
// a fault and a call that never got through are none. Told, the attempt's one outcome is
// `ANSWER_LOST` (or the open call's), and nothing starts it again but a
// person. With no turn sent there is nothing to repeat: the stop is refused,
// the lease runs out and the sweep's new attempt runs.

import { randomUUID } from 'node:crypto';
import { beforeAll, expect, it as vitestIt } from 'vitest';
import { agentRunner } from '../../apps/worker/agent-runner.ts';
import type { ModelBroker } from '../../packages/core-commands/src/commands/model-call.ts';
import { AGENT_TURN_KEY } from '../../packages/core-connectors/src/index.ts';
import { grantTo } from '../commands/fixture.ts';
import { appliedDetail, asAgent, asPerson, codeOf, rows } from '../runtime/schedules-harness.ts';
import { replied } from './agent-draft-world.ts';
import { attemptsOf, pass, shippedBroker } from './agent-drop-world.ts';
import { acceptedPlan, verbsOf, type Seam } from './compute-seam-world.ts';
import {
  named,
  noDatabase,
  outcomesOf,
  restartAndAdvance,
  s,
  shapeOf,
  useStopWorld,
  world,
} from './run-stop-world.ts';
import { line, sends, until, type Line } from './unanswered-line-world.ts';

const it = noDatabase ? vitestIt.skip : vitestIt;

useStopWorld('toldagain');

beforeAll(async () => {
  if (noDatabase) return;
  await s.db.app.withBusiness(s.business, async (tx) => {
    await grantTo(tx, s.decider, 'read', { kind: 'business', id: null }, false, 'docs');
    await grantTo(tx, s.decider, 'write', { kind: 'business', id: null }, false, 'docs');
  });
});

/** A person's Docs folder, and the turn that files a page titled `title` in it. */
async function filing(title: string): Promise<unknown> {
  const made = await asPerson(s, {
    command: 'docs.create_folder',
    operationId: randomUUID(),
    name: `Notes ${title}`,
  });
  const { folderId } = appliedDetail(made, 'docs.create_folder');
  const args = { folderId, title, body: 'What the run found.' };
  return replied('Filing.', [{ id: 'call_1', name: 'docs.create_page', args }]);
}

const pagesTitled = async (title: string): Promise<number> =>
  (
    await rows(s, 'select 1 from public.docs_pages where business_id = $1 and title = $2', [
      s.business,
      title,
    ])
  ).length;

async function plan(api: Line, broker: ModelBroker = shippedBroker()): Promise<Seam> {
  world.provider.mode('answer');
  return await acceptedPlan(
    'told again',
    agentRunner({ operation: AGENT_TURN_KEY }),
    broker,
    api.around,
  );
}

/** One pass of the worker: what it asked for, and what it ended with or threw. */
async function passOf(seam: Seam, api: Line): Promise<{ asked: string[]; ended: unknown }> {
  const before = api.asked.length;
  const ended = await seam.worker
    .applyOnce(seam.taskId)
    .catch((error: unknown) => ({ threw: String(error) }));
  // A call with no connection is sent twice under one id (`agent-call.ts`): one ask.
  const asked = api.asked.slice(before).filter((verb, at, all) => verb !== all[at - 1]);
  return { asked, ended };
}

const THREW = { threw: expect.any(String) };
const answerLost = (seam: Seam) => ({
  ended: { taskId: seam.taskId, outcome: 'unknown_provider_outcome', endCode: 'ANSWER_LOST' },
});

const queuedOn = async (taskId: string): Promise<number> => {
  const answer = await asAgent(s, { command: 'task.queue', operationId: randomUUID() });
  const queue = appliedDetail(answer, 'task.queue')['queue'] as readonly { taskId: string }[];
  return queue.filter((entry) => entry.taskId === taskId).length;
};

/** The reservation the worker first picked up, asked for again. */
const pickupAgain = async (seam: Seam): Promise<string> =>
  codeOf(
    await asAgent(s, {
      command: 'task.pickup',
      operationId: randomUUID(),
      reservationId: seam.log.find((one) => one.verb === 'task.pickup')?.body['reservationId'],
      leaseSeconds: 600,
    }),
  );

/** The lease run out, the sweep and the recovery pass, then the worker's own next pass. */
async function sweptAndPolled(seam: Seam, api: Line): Promise<void> {
  await restartAndAdvance(seam.work());
  await pass();
  await passOf(seam, api);
}

for (const how of ['a fault', 'no connection'] as const) {
  it(`a settled turn's answer lost, and the first run.end met by ${how}: the stop is told, and no attempt runs the step again`, async () => {
    const title = randomUUID();
    const api = line();
    const seam = await plan(api);
    const sent = sends();
    const script = [await filing(title), replied('Drafted.')];
    world.provider.script(script);
    // The first turn is answered, and its page made; the second turn settles with no answer.
    api.served.add('model.call');
    api.once.set('docs.create_page', () => {
      api.lost.set('model.call', how).set('run.end', how);
    });
    const first = await passOf(seam, api);
    api.lost.clear();

    const second = await passOf(seam, api);
    // A new attempt, were one started, would compute the plan as the first did.
    world.provider.script(script);
    await sweptAndPolled(seam, api);

    expect({
      outcomes: shapeOf(await outcomesOf(seam.work())),
      attempts: (await attemptsOf(seam.taskId)).length,
      sends: sends() - sent,
      pages: await pagesTitled(title),
      queued: await queuedOn(seam.taskId),
    }).toEqual({
      outcomes: [named('unknown_provider_outcome', 'ANSWER_LOST')],
      attempts: 1,
      sends: 2,
      pages: 1,
      queued: 0,
    });
    expect(await pickupAgain(seam)).toBe('RESERVATION_NOT_CLAIMABLE');
    expect(first.ended, 'a stop with no answer keeps the work').toEqual(THREW);
    expect(second, 'told again, and only told').toEqual({
      asked: ['task.heartbeat', 'task.dispatch', 'run.end'],
      ended: answerLost(seam),
    });
  }, 180_000);
}

/** A plan whose one turn settled and whose answer and first stop were both lost. */
async function settledAndUntold(): Promise<{ seam: Seam; api: Line; sent: number }> {
  const api = line();
  const seam = await plan(api);
  const sent = sends();
  world.provider.script([replied('Drafted.')]);
  api.served.add('model.call');
  api.lost.set('model.call', 'no connection').set('run.end', 'no connection');
  expect((await passOf(seam, api)).ended).toEqual(THREW);
  return { seam, api, sent };
}

it('every pass whose run.end has no answer keeps the work and tells it again, sending only run.end', async () => {
  const { seam, api, sent } = await settledAndUntold();
  const asked = ['task.heartbeat', 'task.dispatch', 'run.end'];
  for (const how of ['a fault', 'no connection'] as const) {
    api.lost.set('run.end', how);
    // eslint-disable-next-line no-await-in-loop -- one pass after another
    expect(await passOf(seam, api), how).toEqual({ asked, ended: THREW });
  }
  expect(await outcomesOf(seam.work()), 'nothing told yet').toEqual([]);

  api.lost.clear();
  expect(await passOf(seam, api)).toEqual({ asked, ended: answerLost(seam) });
  expect(shapeOf(await outcomesOf(seam.work()))).toEqual([
    named('unknown_provider_outcome', 'ANSWER_LOST'),
  ]);
  const after = await passOf(seam, api);
  expect(after.ended, 'let go').toEqual({ idle: { taskId: seam.taskId } });
  expect(after.asked).not.toContain('task.heartbeat');
  expect(sends() - sent).toBe(1);
}, 180_000);

it('a stop the server recorded whose answer was lost: the next pass lets go, and the record stands', async () => {
  const { seam, api, sent } = await settledAndUntold();
  api.served.add('run.end');
  api.lost.clear();
  api.lost.set('run.end', 'no connection');
  expect((await passOf(seam, api)).ended).toEqual(THREW);
  const recorded = await outcomesOf(seam.work());
  expect(shapeOf(recorded)).toEqual([named('unknown_provider_outcome', 'ANSWER_LOST')]);

  api.lost.clear();
  expect((await passOf(seam, api)).ended, 'the work is gone').toHaveProperty('refused');
  await sweptAndPolled(seam, api);
  expect(await outcomesOf(seam.work())).toEqual(recorded);
  expect(await attemptsOf(seam.taskId)).toHaveLength(1);
  expect(sends() - sent).toBe(1);
}, 180_000);

it('a turn still open: the stop told records the open call once, and no attempt starts', async () => {
  const sent = sends();
  const api = line(async (verb, serving) => {
    if (verb === 'model.call') await until(() => sends() - sent === 1);
    else await serving;
  });
  const broker = shippedBroker();
  const seam = await plan(api, {
    ...broker,
    custody: {
      ...broker.custody,
      // Sent for real, and never said: the call stays dispatched.
      dispatch: async (...request) => {
        await broker.custody.dispatch(...request);
        return await new Promise(() => {});
      },
    },
  });
  world.provider.script([replied('Drafted.')]);
  api.served.add('model.call');
  api.lost.set('model.call', 'a fault').set('run.end', 'no connection');
  expect((await passOf(seam, api)).ended).toEqual(THREW);
  api.lost.clear();
  expect((await passOf(seam, api)).ended).toEqual(answerLost(seam));
  const open = [named('unknown_provider_outcome', 'OPEN_CALL_AT_STOP')];
  expect(shapeOf(await outcomesOf(seam.work()))).toEqual(open);

  world.provider.lookupMode('unreachable');
  try {
    await sweptAndPolled(seam, api);
  } finally {
    world.provider.lookupMode('honest');
  }
  expect(shapeOf(await outcomesOf(seam.work()))).toEqual(open);
  expect(await attemptsOf(seam.taskId)).toHaveLength(1);
  expect(await queuedOn(seam.taskId)).toBe(0);
  expect(await pickupAgain(seam)).toBe('RESERVATION_NOT_CLAIMABLE');
  expect(sends() - sent).toBe(1);
}, 180_000);

it('nothing sent yet: the stop is refused, and the new attempt the sweep starts is computed by the same worker', async () => {
  const api = line();
  const seam = await plan(api);
  const sent = sends();
  api.lost.set('task.read', 'no connection');
  expect((await passOf(seam, api)).ended).toEqual(THREW);
  api.lost.clear();
  expect((await passOf(seam, api)).ended).toEqual(answerLost(seam));
  expect(await outcomesOf(seam.work()), 'no call shows an answer lost').toEqual([]);
  expect(sends() - sent).toBe(0);

  await restartAndAdvance(seam.work());
  expect(shapeOf(await outcomesOf(seam.work()))).toEqual([named('lease_lost', 'LEASE_EXPIRED')]);
  world.provider.script([replied('Drafted.')]);
  expect((await passOf(seam, api)).ended).toMatchObject({ handedBack: { taskId: seam.taskId } });
  expect(sends() - sent).toBe(1);
  expect(verbsOf(seam).filter((verb) => verb === 'model.call')).toHaveLength(1);
  expect(await attemptsOf(seam.taskId)).toHaveLength(2);
}, 180_000);
