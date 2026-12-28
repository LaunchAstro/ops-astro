// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite conformance: Subtask archive mark (#3803): a subtask archived by its parent's completion is live again when moved under an open task or the top level, or restored from the bin after that parent reopened; under a completed parent it stays archived.
//
// Completing a task archives its unfinished subtasks, and reopening it brings
// them back. A subtask moved away, or in the bin when that happens, is out of
// the reopening's reach (#3803): it is live again, in the state it had, wherever
// it lands but under a completed parent.

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import { agentWorld, type AgentWorld, type Decider } from './agent-fixture.ts';
import { executeRead } from '../../packages/core-commands/src/reads/execute.ts';
import { isCommandRefusal } from '../../packages/core-commands/src/commands/refusal.ts';

type Body = Readonly<Record<string, unknown>>;
interface Row {
  readonly revision: number;
  readonly data: Body;
}

let world: AgentWorld;
let mia: Decider;

const send = async (body: Body) => {
  const answer = await world.asPerson(mia, { operationId: randomUUID(), ...body });
  if (isCommandRefusal(answer))
    throw new Error(`${String(body['command'])} refused ${answer.code}`);
  return answer;
};
const row = async (id: string): Promise<Row> => {
  const [found] = await world.db.admin.execute<Row>(
    'select revision::int as revision, data from public.records where id = $1',
    [id],
  );
  if (found === undefined) throw new Error('no such task');
  return found;
};
const on = async (recordId: string, command: string, operands: Body = {}) =>
  await send({
    command,
    recordId,
    expectedRevision: (await row(recordId)).revision,
    ...operands,
  });
const create = async (operands: Body = {}): Promise<string> =>
  (await send({ command: 'task.create', fields: { title: 'archive' }, ...operands })).recordId ??
  '';
const archived = async (id: string): Promise<boolean> => 'archived_at' in (await row(id)).data;

/** A completed parent and its archived subtask, with the state the subtask had. */
async function archivedStep() {
  const parent = await create({ stateKey: 'active' });
  const step = await create({ parentId: parent, stateKey: 'active' });
  const { state } = (await row(step)).data;
  await on(parent, 'task.complete');
  expect(await archived(step)).toBe(true);
  return { parent, step, state };
}
const reopen = async (id: string) => await on(id, 'task.reopen', { reason: 'not finished' });
const historyOf = async (recordId: string): Promise<readonly string[]> => {
  const read = { read: 'task.read', recordId } as never;
  const answer = await executeRead(world.db.app, world.business, mia.presented, read);
  if (isCommandRefusal(answer) || !('task' in answer)) throw new Error('task not answered');
  return answer.task.history.map((entry) => entry.operation);
};

beforeAll(async () => {
  world = await agentWorld('step_archive', 'step-archive');
  mia = await world.decider('Mia');
}, 120_000);
afterAll(async () => {
  await world?.drop();
});

describe.skipIf(databaseUrlFromEnvironment() === undefined)('an archived subtask', () => {
  it('is live again, in the state it had, under an open task or at the top level', async () => {
    for (const to of [await create({ stateKey: 'active' }), null]) {
      /* eslint-disable no-await-in-loop -- one move at a time */
      const { step, state } = await archivedStep();
      await on(step, 'task.reparent', { parentId: to });
      const { data } = await row(step);
      expect(data).not.toHaveProperty('archived_at');
      expect(data).not.toHaveProperty('archived_why');
      expect(data['state']).toBe(state);
      /* eslint-enable no-await-in-loop */
    }
  });

  it('stays archived under another completed task, and comes back when that one reopens', async () => {
    const { parent, step } = await archivedStep();
    const other = await create({ stateKey: 'active' });
    await on(other, 'task.complete');
    await on(step, 'task.reparent', { parentId: other });
    expect(await archived(step)).toBe(true);
    await reopen(parent);
    expect(await archived(step)).toBe(true);
    await reopen(other);
    expect(await archived(step)).toBe(false);
  });

  it('binned while its parent was reopened, it is live when restored, and its history says so', async () => {
    const { parent, step, state } = await archivedStep();
    const { detail } = await on(step, 'task.trash');
    await reopen(parent);
    await send({ command: 'task.restore', batchId: detail['batchId'] });
    expect(await archived(step)).toBe(false);
    expect((await row(step)).data['state']).toBe(state);
    expect((await historyOf(step)).at(-1)).toBe('task.restore');
  });

  it('binned and restored under a parent still completed, it stays archived', async () => {
    const { step } = await archivedStep();
    const { detail } = await on(step, 'task.trash');
    await send({ command: 'task.restore', batchId: detail['batchId'] });
    expect(await archived(step)).toBe(true);
  });
});
