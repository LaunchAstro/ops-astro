// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant isolation: #636: time.running answers the caller's own running timer by its entry's fields alone (task id, entry id, start), found and stoppable after task:read is lost, never the task's title; another person's, a client reader's and another business's timers are never in it, and a caller holding no grant is refused
//
// #636: `time.running`, the caller's own running timer wherever it runs. A
// person who lost `task:read` on the task their timer runs against had no
// way in the app to find it, so no way to stop it: the only answers carrying
// `time.running` were the task's own read, and a second Start's refusal names
// no task. This read answers the entry's own fields (its task's identifier,
// its id and its start) and nothing of the task: no title, key, stage or
// count. It names only the caller's person in the caller's business, so
// another person's timer, another client's and another business's are never
// in it. Losing access does not end the timer; stopping it then is ORCH57's
// (`task-time-bounds.test.ts`).

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import { enrol, grantTo, type Member } from './fixture.ts';
import { executeRead } from '../../packages/core-commands/src/reads/execute.ts';
import { isCommandRefusal } from '../../packages/core-commands/src/commands/refusal.ts';
import { revokeGrant } from '../../packages/core-records/src/authority/grants.ts';
import type { BusinessId } from '../../packages/core-records/src/index.ts';
import { CANARY, entryIdOf, outcomeOf, timeWorld, type TimeWorld } from './time-world.ts';

const serverUrl = databaseUrlFromEnvironment();

if (serverUrl === undefined) {
  console.warn(
    'time-running-read: DATABASE_URL is unset, so nothing below ran and nothing is proved.',
  );
}

let w: TimeWorld;

beforeAll(async () => {
  if (serverUrl !== undefined) w = await timeWorld('trr');
}, 180_000);

afterAll(async () => {
  await w?.db.drop();
});

async function running(business: BusinessId, member: Member) {
  const answer = await executeRead(w.db.app, business, member.presented, {
    read: 'time.running',
  } as never);
  return { answer, body: JSON.stringify(answer) };
}

const runningOf = (answer: unknown): unknown =>
  isCommandRefusal(answer as never) ? answer : (answer as { running: unknown }).running;

describe.skipIf(serverUrl === undefined)('time.running answers the own timer', () => {
  it('answers no timer, then the running one by its entry’s own fields, then none once stopped', async () => {
    const task = await w.fresh(w.alpha, w.ada, CANARY);
    expect(runningOf((await running(w.alpha, w.ada)).answer)).toBeNull();
    const started = await w.as(w.alpha, w.ada, { command: 'time.start', taskId: task });
    const seen = await running(w.alpha, w.ada);
    const timer = runningOf(seen.answer) as Record<string, unknown>;
    expect(Object.keys(timer).toSorted()).toStrictEqual(['entryId', 'startedAt', 'taskId']);
    expect(timer['taskId']).toBe(task);
    expect(timer['entryId']).toBe(entryIdOf(started));
    // The entry's fields only: the task's title never rides along.
    expect(seen.body).not.toContain(CANARY);
    await w.as(w.alpha, w.ada, { command: 'time.stop', taskId: task });
    expect(runningOf((await running(w.alpha, w.ada)).answer)).toBeNull();
  });
});

describe.skipIf(serverUrl === undefined)('time.running after task:read is lost', () => {
  it('after task:read is lost the timer is still found, nothing of the task is sent, and Stop ends it', async () => {
    const task = await w.fresh(w.alpha, w.ada, CANARY);
    const grantId = await w.db.app.withBusiness(
      w.alpha,
      async (tx) => await grantTo(tx, w.clientA, 'read', { kind: 'record', id: task }),
    );
    const started = await w.as(w.alpha, w.clientA, { command: 'time.start', taskId: task });
    expect(outcomeOf(started)).toStrictEqual({ applied: true });
    await w.db.app.withBusiness(w.alpha, async (tx) => {
      await revokeGrant(tx, grantId);
    });
    const seen = await running(w.alpha, w.clientA);
    expect(runningOf(seen.answer)).toStrictEqual({
      taskId: task,
      entryId: entryIdOf(started),
      startedAt: expect.any(String),
    });
    expect(seen.body).not.toContain(CANARY);
    // The ids it gave are enough to stop it, and only it.
    const { taskId, entryId } = runningOf(seen.answer) as { taskId: string; entryId: string };
    const stopped = await w.as(w.alpha, w.clientA, {
      command: 'time.stop',
      taskId,
      expectedEntryId: entryId,
    });
    expect(outcomeOf(stopped)).toStrictEqual({ applied: true });
    expect(runningOf((await running(w.alpha, w.clientA)).answer)).toBeNull();
  });
});

describe.skipIf(serverUrl === undefined)('time.running crosses no boundary', () => {
  it('another person’s, another client reader’s and another business’s timers are never in it', async () => {
    const shared = await w.fresh(w.alpha, w.ada, CANARY);
    const clientTask = await w.fresh(w.alpha, w.ada, `${CANARY}-client`);
    const foreign = await w.fresh(w.bravo, w.bravoOwner, `${CANARY}-bravo`);
    await w.db.app.withBusiness(w.alpha, async (tx) => {
      await grantTo(tx, w.clientA, 'read', { kind: 'record', id: clientTask });
    });
    // Another person in the business (Noah), a record-scoped client reader
    // (clientA) and another business's owner each run a timer.
    expect(
      outcomeOf(await w.as(w.alpha, w.noah, { command: 'time.start', taskId: shared })),
    ).toStrictEqual({ applied: true });
    expect(
      outcomeOf(await w.as(w.alpha, w.clientA, { command: 'time.start', taskId: clientTask })),
    ).toStrictEqual({ applied: true });
    expect(
      outcomeOf(await w.as(w.bravo, w.bravoOwner, { command: 'time.start', taskId: foreign })),
    ).toStrictEqual({ applied: true });
    // Ada reads every task of her business and runs none: her answer is empty.
    const ada = await running(w.alpha, w.ada);
    expect(runningOf(ada.answer)).toBeNull();
    for (const marker of [shared, clientTask, foreign, CANARY])
      expect(ada.body).not.toContain(marker);
    // Each sees their own and no one else's.
    const noah = await running(w.alpha, w.noah);
    expect((runningOf(noah.answer) as { taskId: string }).taskId).toBe(shared);
    for (const marker of [clientTask, foreign]) expect(noah.body).not.toContain(marker);
    const client = await running(w.alpha, w.clientA);
    expect((runningOf(client.answer) as { taskId: string }).taskId).toBe(clientTask);
    for (const marker of [shared, foreign]) expect(client.body).not.toContain(marker);
    // Ada's grant reaches nothing in bravo: the read there names no timer of bravo's.
    const across = await running(w.bravo, w.ada);
    for (const marker of [foreign, CANARY]) expect(across.body).not.toContain(marker);
    if (!isCommandRefusal(across.answer as never)) expect(runningOf(across.answer)).toBeNull();
    await w.as(w.alpha, w.noah, { command: 'time.stop', taskId: shared });
    await w.as(w.alpha, w.clientA, { command: 'time.stop', taskId: clientTask });
    await w.as(w.bravo, w.bravoOwner, { command: 'time.stop', taskId: foreign });
  });
});

describe.skipIf(serverUrl === undefined)('time.running without a grant', () => {
  it('a person holding no grant at all is refused, and sent nothing', async () => {
    const nobody = await enrol(w.db.app, w.alpha, 'no-grant');
    const seen = await running(w.alpha, nobody);
    expect(isCommandRefusal(seen.answer as never)).toBe(true);
    expect(seen.body).not.toContain('taskId');
  });
});
