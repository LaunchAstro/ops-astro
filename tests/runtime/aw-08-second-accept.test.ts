// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: its reason is in tests/db/suites-history.json
//
// AW-08's invariant, `the_second_accept_is_the_only_gate`, through the
// production command entry. Accepting the plan lets the agent work; it never
// releases an effect. The agent hands its output back for review, the effect
// its successor. Accepting that reviewed output is the launch: the one open
// decision, and the only thing that lets the effect be dispatched, once.
//
// Written before the code it covers. At this head the plan accept alone lets
// the effect be dispatched, so the first assertion is red for that reason.

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it as vitestIt } from 'vitest';
import { markReviewedOutput } from '../../packages/core-runtime/src/reviewed-output.ts';
import { marksOf } from './aw-08-world.ts';
import {
  appliedDetail,
  approve,
  asAgent,
  asPerson,
  codeOf,
  createTask,
  freshPurpose,
  handbackBody,
  openSchedules,
  pickup,
  proposeBody,
  revisionOf,
  rows,
  type Schedules,
} from './schedules-harness.ts';

const noDatabase = process.env['DATABASE_URL'] === undefined;
const it = noDatabase ? vitestIt.skip : vitestIt;

let s: Schedules;

beforeAll(async () => {
  if (noDatabase) return;
  s = await openSchedules('aw08_second_accept', 1_000_000);
}, 180_000);

afterAll(async () => {
  if (noDatabase) return;
  await s.db.drop();
});

const EFFECT = { kind: 'synthetic_comment', payload: {} } as const;

/** Steps of the task's runs that a dispatch has marked. */
async function marked(taskId: string): Promise<number> {
  const found = await rows<{ n: string }>(
    s,
    `select count(*)::text as n
       from public.planned_steps st
       join public.gates g on g.business_id = st.business_id and g.run_id = st.run_id
       join public.proposal_lineages l on l.business_id = g.business_id and l.id = g.lineage_id
      where l.business_id = $1 and l.task_id = $2 and st.dispatch_marked`,
    [s.business, taskId],
  );
  return Number(found[0]?.n);
}

/** The task's open decisions: each pending gate, with its version. */
async function openDecisions(
  taskId: string,
): Promise<readonly { gateId: string; versionId: string }[]> {
  return await rows<{ gateId: string; versionId: string }>(
    s,
    `select g.id as "gateId", g.version_id as "versionId"
       from public.gates g
       join public.proposal_lineages l on l.business_id = g.business_id and l.id = g.lineage_id
      where l.business_id = $1 and l.task_id = $2 and g.state = 'pending'`,
    [s.business, taskId],
  );
}

const dispatchBody = (picked: Record<string, unknown>): Record<string, unknown> => ({
  command: 'task.dispatch',
  operationId: randomUUID(),
  leaseId: picked['leaseId'],
  fence: picked['fence'],
});

it('the_second_accept_is_the_only_gate: the plan accept never releases an effect; accepting the reviewed output does, once', async () => {
  const taskId = await createTask(s, `aw08-${randomUUID()}`);
  const plan = appliedDetail(
    await asPerson(s, {
      ...proposeBody(taskId, await revisionOf(s, taskId), { purpose: freshPurpose() }),
      step: EFFECT,
    }),
    'task.propose',
  );
  const working = await pickup(s, (await approve(s, plan))['reservationId']);
  const credential = String(working['credential']);

  const early = await asAgent(s, dispatchBody(working), credential);
  expect(codeOf(early), 'the plan accept alone released the effect').not.toBe('applied');
  expect(await marked(taskId)).toBe(0);

  const successor = {
    purpose: freshPurpose(),
    maximumMinor: 2_000,
    currency: 'AUD',
    payload: { change: 'the reviewed output' },
    step: EFFECT,
  };
  appliedDetail(await asAgent(s, handbackBody(working, successor), credential), 'task.handback');
  const open = await openDecisions(taskId);
  expect(open.length, 'exactly one accept is open: the reviewed output').toBe(1);
  expect(await marked(taskId)).toBe(0);

  const launched = await pickup(s, (await approve(s, open[0] ?? {}))['reservationId']);
  appliedDetail(
    await asAgent(s, dispatchBody(launched), String(launched['credential'])),
    'dispatch',
  );
  expect(await marked(taskId)).toBe(1);
  expect(await openDecisions(taskId)).toEqual([]);
});

/** A mark the database refuses, written straight through the application role. */
async function markRefusedAsOlder(versionId: unknown, lineageId: unknown, leaseId: unknown) {
  const mark = {
    versionId: String(versionId),
    lineageId: String(lineageId),
    leaseId: String(leaseId),
  };
  await expect(
    s.db.app.withBusiness(s.business, async (tx) => await markReviewedOutput(tx, mark)),
  ).rejects.toThrow(/newer than the lease's work/u);
}

it('AW-08 mark: a lease marks only newer work on its lineage, never the plan it ran under', async () => {
  const taskId = await createTask(s, `aw08-mark-${randomUUID()}`);
  const plan = appliedDetail(
    await asPerson(s, {
      ...proposeBody(taskId, await revisionOf(s, taskId), { purpose: freshPurpose() }),
      step: EFFECT,
    }),
    'task.propose',
  );
  const working = await pickup(s, (await approve(s, plan))['reservationId']);
  const successor = {
    purpose: freshPurpose(),
    maximumMinor: 2_000,
    currency: 'AUD',
    payload: { change: 'the reviewed output' },
    step: EFFECT,
  };
  const back = appliedDetail(
    await asAgent(s, handbackBody(working, successor), String(working['credential'])),
    'task.handback',
  );

  // The plan's own lease never marks the plan; the launch's lease never marks older work.
  await markRefusedAsOlder(plan['versionId'], plan['lineageId'], working['leaseId']);
  const open = await openDecisions(taskId);
  const launched = await pickup(s, (await approve(s, open[0] ?? {}))['reservationId']);
  await markRefusedAsOlder(plan['versionId'], plan['lineageId'], launched['leaseId']);

  // Control: the handback's own successor is the one mark, and its launch dispatches.
  expect(await marksOf(s, taskId)).toEqual([back['successorVersionId']]);
  appliedDetail(
    await asAgent(s, dispatchBody(launched), String(launched['credential'])),
    'dispatch',
  );
});

/** The lease's hand-back for review, as the agent. */
const handBackForReview = async (working: Record<string, unknown>) =>
  await asAgent(
    s,
    handbackBody(working, {
      purpose: freshPurpose(),
      maximumMinor: 1_000,
      currency: 'AUD',
      payload: { change: 'output' },
      step: EFFECT,
    }),
    String(working['credential']),
  );
/** A person's own newer version on the lineage. */
const personRevises = async (taskId: string, lineageId: unknown) =>
  appliedDetail(
    await asPerson(s, {
      ...proposeBody(taskId, await revisionOf(s, taskId), {
        purpose: freshPurpose(),
        maximumMinor: 1_000,
        lineageId: String(lineageId),
      }),
      step: EFFECT,
    }),
    'task.propose',
  );
/** A plan proposed, approved and picked up: the lease working on it. */
const leaseWorking = async (taskId: string) => {
  const plan = appliedDetail(
    await asPerson(s, {
      ...proposeBody(taskId, await revisionOf(s, taskId), { purpose: freshPurpose() }),
      step: EFFECT,
    }),
    'task.propose',
  );
  return { plan, lease: await pickup(s, (await approve(s, plan))['reservationId']) };
};

// A2: only the lease's own hand-back is marked. The handback marks the
// successor it writes, and `propose` marks a revision only when the lease's
// holder proposed it; nothing else calls `markReviewedOutput`. So no path
// lets a lease mark a person's newer version on its lineage: proven here
// through the command entry, with no code of its own.
it("AW-08 mark: a lease cannot mark a person's newer version on its lineage as reviewed output", async () => {
  // While the lease works: the person's newer version ends it, and its hand-back marks nothing.
  const during = await createTask(s, `aw08-own-${randomUUID()}`);
  const live = await leaseWorking(during);
  await personRevises(during, live.plan['lineageId']);
  expect(codeOf(await handBackForReview(live.lease))).not.toBe('applied');
  expect(await marksOf(s, during)).toEqual([]);

  // Positive control: the lease's own hand-back is the one mark. A person's
  // newer version after it is not marked, and the spent lease marks nothing more.
  const after = await createTask(s, `aw08-own-${randomUUID()}`);
  const done = await leaseWorking(after);
  const back = appliedDetail(await handBackForReview(done.lease), 'task.handback');
  expect(await marksOf(s, after)).toEqual([back['successorVersionId']]);
  await personRevises(after, done.plan['lineageId']);
  expect(codeOf(await handBackForReview(done.lease))).not.toBe('applied');
  expect(await marksOf(s, after)).toEqual([back['successorVersionId']]);
});
