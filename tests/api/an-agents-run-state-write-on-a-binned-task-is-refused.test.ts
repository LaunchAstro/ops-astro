// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: #3822: an agent's run.revise_state on a task in the trash is NOT_FOUND and appends no version, its lease and delegation still live; once the task is restored it lands.
//
// #3822: on the agent route `run.revise_state` finds no task once the task is
// in the trash, though the agent's lease and delegation on it are still live,
// and appends no version. Restored, the same delegation revises the run.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { restoreBatch, trashSubtree } from '../../packages/core-records/src/index.ts';
import { createWorld, serverUrl, type World } from '../acceptance/world.ts';
import { grantTo } from '../commands/fixture.ts';
import { agentOnWork, asAgent, signed, type Signed } from './c54-fixture.ts';

/** The state versions kept for a run. */
const versions = async (world: World, runId: string): Promise<number | undefined> =>
  (
    await world.db.admin.execute<{ readonly n: number }>(
      'select count(*)::int as n from public.run_states where run_id = $1',
      [runId],
    )
  )[0]?.n;

describe.skipIf(serverUrl === undefined)('an agent run-state write on a binned task', () => {
  let world: World;
  let ada: Signed;

  beforeAll(async () => {
    world = await createWorld('agentrunbinned');
    ada = signed(world.ada);
    // ada holds run:write, so the delegation the pickup mints carries `run`.
    await world.db.app.withBusiness(world.alpha, async (tx) => {
      await grantTo(tx, ada, 'write', undefined, false, 'run');
    });
  }, 180_000);
  afterAll(async () => await world?.close());

  it('is NOT_FOUND and appends nothing; once the task is restored it lands', async () => {
    const { taskId, credential } = await agentOnWork(world, ada);
    const [run] = await world.db.admin.execute<{ readonly id: string }>(
      'select id from public.planned_runs where task_id = $1',
      [taskId],
    );
    const runId = String(run?.id);
    const revise = async () =>
      await asAgent(
        world,
        'run.revise_state',
        { recordId: taskId, runId, expectedVersion: 0, knowledge: ['agreed'], unknowns: [] },
        credential,
      );
    const binned = await world.db.app.withBusiness(
      world.alpha,
      async (tx) => await trashSubtree(tx, { rootId: taskId, actorId: ada.actorId }),
    );
    if (!('batchId' in binned)) throw new Error('the fixture could not bin the task');
    expect({ answer: (await revise()).code, versions: await versions(world, runId) }).toEqual({
      answer: 'NOT_FOUND',
      versions: 0,
    });
    await world.db.app.withBusiness(world.alpha, async (tx) => {
      await restoreBatch(tx, { batchId: binned.batchId });
    });
    expect({ answer: (await revise()).code, versions: await versions(world, runId) }).toEqual({
      answer: 'ok',
      versions: 1,
    });
  });
});
