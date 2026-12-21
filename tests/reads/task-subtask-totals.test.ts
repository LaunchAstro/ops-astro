// SPDX-License-Identifier: AGPL-3.0-only
import { afterAll, beforeAll, expect, it } from 'vitest';
import { executeRead } from '../../packages/core-commands/src/reads/execute.ts';
import { revokeGrant } from '../../packages/core-records/src/authority/grants.ts';
import { isCommandRefusal } from '../../packages/core-commands/src/commands/refusal.ts';
import { grantTo, shareWithClient, type Member } from '../commands/fixture.ts';
import {
  alpha,
  bravo,
  bravoOwner,
  CANARY,
  command,
  dropSteps,
  ids,
  make,
  owner,
  pairReader,
  read,
  revisionOf,
  seed,
  seeded,
  serverUrl,
} from './steps-world.ts';

async function estimate(recordId: string, minutes: number) {
  await command(alpha, owner, {
    command: 'task.update',
    recordId,
    expectedRevision: await revisionOf(recordId),
    fields: { estimated_minutes: minutes },
  });
}

async function detail(member: Member, id: string) {
  const answer = await read(alpha, member, id);
  if (isCommandRefusal(answer) || !('task' in answer)) throw new Error('task.read refused');
  return answer.task;
}

const log = (taskId: string, duration: string) =>
  command(alpha, owner, { command: 'time.log', taskId, duration, note: CANARY });

beforeAll(async () => {
  if (serverUrl === undefined) return;
  await seed();
  await seeded().app.withBusiness(alpha, async (tx) => {
    await grantTo(tx, owner, 'write', undefined, false, 'time');
  });
  await seeded().app.withBusiness(bravo, async (tx) => {
    await grantTo(tx, bravoOwner, 'write', undefined, false, 'time');
  });
  const parent = ids['parent'] ?? '';
  const first = ids['first'] ?? '';
  const grandchild = await make(alpha, owner, 'grandchild', 'Proofread', { parentId: first });
  const beyond = await make(alpha, owner, 'beyond', 'Test', { parentId: ids['second'] ?? '' });
  await seeded().app.withBusiness(alpha, async (tx) => {
    await grantTo(tx, pairReader, 'read', { kind: 'record', id: grandchild });
    await grantTo(tx, pairReader, 'read', { kind: 'record', id: beyond });
  });
  await estimate(parent, 60);
  await estimate(grandchild, 45);
  await estimate(beyond, 120);
  await estimate(ids['stray'] ?? '', 600);
  await log(parent, '5m');
  await log(first, '10m');
  await log(grandchild, '15m');
  await log(grandchild, '20m');
  await log(beyond, '30m');
  await log(ids['stray'] ?? '', '1h');
  await command(bravo, bravoOwner, {
    command: 'time.log',
    taskId: ids['foreign'],
    duration: '2h',
  });
}, 180_000);
afterAll(dropSteps);

it.skipIf(serverUrl === undefined)(
  'counts each task once along readable paths and keeps entries on their own task',
  async () => {
    const parent = ids['parent'] ?? '';
    const limited = await detail(pairReader, parent);
    expect(limited.estimateMinutes).toBe(60);
    expect(limited.time).toMatchObject({
      entries: [],
      totalMinutes: 5,
      rollup: { estimateMinutes: 105, actualMinutes: 50 },
    });
    const body = JSON.stringify(limited);
    expect(body).not.toContain(CANARY);
    expect(body).not.toContain(ids['beyond']);
    expect(body).not.toContain(ids['stray']);
    expect(body).not.toContain(ids['foreign']);
    expect((await detail(pairReader, ids['beyond'] ?? '')).time?.totalMinutes).toBe(30);
    expect((await detail(owner, parent)).time).toMatchObject({
      entries: [{ minutes: 5 }],
      totalMinutes: 5,
      rollup: { estimateMinutes: 825, actualMinutes: 140 },
    });
  },
);

it.skipIf(serverUrl === undefined)(
  'keeps the board inputs task-local so its own rollup counts each row once',
  async () => {
    const answer = await executeRead(seeded().app, alpha, pairReader.presented, {
      read: 'task.board',
      board: null,
    });
    if (isCommandRefusal(answer) || !('tasks' in answer)) throw new Error('task.board refused');
    expect(answer.tasks.find((row) => row.id === ids['parent'])).toMatchObject({
      estimateMinutes: 60,
      actualMinutes: 5,
    });
    expect(answer.tasks.find((row) => row.id === ids['first'])).toMatchObject({
      estimateMinutes: null,
      actualMinutes: 10,
    });
  },
);

it.skipIf(serverUrl === undefined)(
  'drops a whole branch on revocation even with a grant on the grandchild',
  async () => {
    const parent = ids['parent'] ?? '';
    const grant = await seeded().app.withBusiness(
      alpha,
      async (tx) =>
        await grantTo(tx, pairReader, 'read', { kind: 'record', id: ids['second'] ?? '' }),
    );
    expect((await detail(pairReader, parent)).time?.rollup).toStrictEqual({
      estimateMinutes: 225,
      actualMinutes: 80,
    });
    await seeded().app.withBusiness(alpha, async (tx) => await revokeGrant(tx, grant));
    expect((await detail(pairReader, parent)).time?.rollup).toStrictEqual({
      estimateMinutes: 105,
      actualMinutes: 50,
    });
  },
);

it.skipIf(serverUrl === undefined)(
  'distinguishes no estimate from zero and ignores deleted logs and a running timer',
  async () => {
    const root = await make(alpha, owner, 'root', 'Plan');
    const child = await make(alpha, owner, 'child', 'Draft', { parentId: root });
    const entry = await log(child, '25m');
    expect((await detail(owner, root)).time?.rollup).toStrictEqual({
      estimateMinutes: null,
      actualMinutes: 25,
    });
    await command(alpha, owner, { command: 'time.delete', entryId: entry.detail['entryId'] });
    await command(alpha, owner, { command: 'time.start', taskId: child });
    await estimate(child, 0);
    const task = await detail(owner, root);
    expect(task.time).toStrictEqual({
      entries: [],
      running: null,
      totalMinutes: 0,
      rollup: { estimateMinutes: 0, actualMinutes: 0 },
    });
  },
);

it.skipIf(serverUrl === undefined)('keeps the rollup off the shared task read', async () => {
  const parent = ids['parent'] ?? '';
  const outside = await shareWithClient(seeded().app, alpha, owner, parent);
  const result = await read(alpha, outside, parent);
  expect(result).toMatchObject({ ok: true });
  expect(JSON.stringify(result)).not.toMatch(/"rollup"|"actualMinutes"|"totalMinutes"/u);
});

it.skipIf(serverUrl === undefined)(
  'counts each task once even if its parent chain loops',
  async () => {
    const root = await make(alpha, owner, 'loopRoot', 'Scope');
    const child = await make(alpha, owner, 'loopChild', 'Review', { parentId: root });
    await estimate(root, 30);
    await estimate(child, 30);
    await log(child, '5m');
    await seeded().admin.execute(
      `update public.records set data = jsonb_set(data, '{parent}', to_jsonb($2::text))
      where id = $1`,
      [root, child],
    );
    expect((await detail(owner, root)).time?.rollup).toStrictEqual({
      estimateMinutes: 60,
      actualMinutes: 5,
    });
  },
);
