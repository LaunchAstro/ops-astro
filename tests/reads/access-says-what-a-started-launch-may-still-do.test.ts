// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite conformance isolation: Access says of a launched agent, before and after it starts, what task.read, task.comment and task.update answer under its credential, and the read waits on no lock a command holds
//
// `access.read` says of a launched agent what the server still lets it do.
// Before the agent takes its launch, the keys shown are the ones `task.read`,
// `task.comment` and `task.update` allow under its credential. Once it has
// started, it is said to be held to its run and only its task's read is
// shown, as those three then answer; so is the pickup it makes. An ordinary
// delegation reads as before, and the read waits on no lock a command holds on a launch's task.

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { executeRead } from '../../packages/core-commands/src/reads/execute.ts';
import { readAccess } from '../../packages/core-commands/src/reads/people.ts';
import type { BusinessId, Database } from '../../packages/core-records/src/index.ts';
import { applied, ownerLaunchWorld, type OwnerLaunchWorld } from '../api/owner-launch-world.ts';
import { codeOf } from '../commands/agent-fixture.ts';
import { aiWorld, created, minted, revisionOf, type AiWorld } from '../commands/ai-assign-world.ts';
import {
  APPLIED,
  derivedFor,
  launchedTask,
  launchOf,
  take,
} from '../commands/take-launch-world.ts';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import { grantTo } from '../commands/fixture.ts';
import { holdRow } from '../support/lock-wait-race.ts';

const serverUrl = databaseUrlFromEnvironment();
if (serverUrl === undefined) {
  console.warn('reads/access-says-what-a-started-launch: DATABASE_URL is unset, so nothing ran.');
}

/** What Access says of one delegation: whether it is held to its run, and its keys. */
async function saidOf(db: Database, business: BusinessId, delegationId: string) {
  const answer = await db.withBusiness(business, async (tx) => {
    await tx.query("set local lock_timeout = '2s'");
    return await readAccess(tx);
  });
  const agent = answer.agents.find((each) => each.delegationId === delegationId);
  return (
    agent && {
      heldToRun: agent.heldToRun,
      keys: agent.permissions.map((each) => `${each.collection}:${each.action}`).toSorted(),
    }
  );
}

/** The keys of the three commands that apply under `credential`, each really sent. */
async function allowed(taskId: string, credential: string): Promise<readonly string[]> {
  const send = async (command: string, fields: object): Promise<string> =>
    codeOf(
      await w.world.asAgent(
        { command, operationId: randomUUID(), recordId: taskId, ...fields } as never,
        credential,
      ),
    );
  const answers = {
    'task:read': await send('task.read', {}),
    'task:comment': await send('task.comment', { body: 'A note', audience: 'internal' }),
    'task:write': await send('task.update', {
      expectedRevision: await revisionOf(w, taskId),
      fields: { title: 'Retitled by the agent' },
    }),
  };
  return Object.entries(answers)
    .filter(([, code]) => code === APPLIED)
    .map(([key]) => key)
    .toSorted();
}

/** The shown keys that those three commands ask. */
const asked = (keys: readonly string[] = []) =>
  keys.filter((key) => ['task:read', 'task:comment', 'task:write'].includes(key));

const live = describe.skipIf(serverUrl === undefined);
let w: AiWorld;
beforeAll(async () => {
  if (serverUrl !== undefined) w = await aiWorld('accesslaunch');
}, 180_000);
afterAll(async () => {
  await w?.world.drop();
});

live('Access and a launch', () => {
  it('says before and after the start what the three commands answer', async () => {
    const task = await launchedTask(w, 'Shown as it is');
    const launched = await launchOf(w, task);
    const credential = await derivedFor(w, launched.id);
    const said = async () => await saidOf(w.world.db.app, w.world.business, launched.delegationId);

    const waiting = await said();
    expect(waiting?.keys).toContain('task:write');
    expect(asked(waiting?.keys)).toEqual(await allowed(task, credential));

    expect(codeOf(await take(w, launched.id))).toBe(APPLIED);
    // The shown keys against the answers first: the fault itself, then the field that says it.
    const started = await said();
    expect(asked(started?.keys)).toEqual(await allowed(task, credential));
    expect(started).toEqual({ heldToRun: true, keys: ['task:read'] });
    expect(waiting?.heldToRun).toBe(false);
  });

  it('only a person who may read Access is told it', async () => {
    const launched = await launchOf(w, await launchedTask(w, 'Told to whom'));
    expect(codeOf(await take(w, launched.id))).toBe(APPLIED);
    const readAs = async () =>
      await executeRead(w.world.db.app, w.world.business, w.q.presented, {
        read: 'access.read',
      });
    const refused = await readAs();
    expect(refused).toMatchObject({ refused: true, code: 'SCOPE_NOT_GRANTED' });
    expect(JSON.stringify(refused)).not.toMatch(/heldToRun|agents/u);
    await w.world.db.app.withBusiness(w.world.business, async (tx) => {
      await grantTo(tx, w.q, 'manage', undefined, false, 'access');
    });
    expect(await readAs()).toMatchObject({
      agents: expect.arrayContaining([
        expect.objectContaining({ delegationId: launched.delegationId, heldToRun: true }),
      ]) as unknown,
    });
  });
});

live('Access and a delegation no launch made', () => {
  it('an ordinary delegation reads as before', async () => {
    const task = await created(w, w.p, 'No launch here');
    const delegationId = await minted(w, w.p, task);
    expect(await saidOf(w.world.db.app, w.world.business, delegationId)).toEqual({
      heldToRun: false,
      keys: ['task:read', 'task:write'],
    });
  });
});

live('Access while a command holds a launched task', () => {
  // The command check locks the task of a launch; a read that asked it would time out here.
  it.each(['waiting', 'started'])('reads a %s launch without waiting', async (state) => {
    const task = await launchedTask(w, `Held while ${state}`);
    const launched = await launchOf(w, task);
    if (state === 'started') expect(codeOf(await take(w, launched.id))).toBe(APPLIED);
    expect((await launchOf(w, task)).state).toBe(state);
    const held = await holdRow(
      w.world.db,
      'select 1 from public.records where id = $1 for update',
      [task],
    );
    try {
      const said = await saidOf(w.world.db.app, w.world.business, launched.delegationId);
      expect(said?.keys).toContain('task:read');
    } finally {
      await held.letGo();
    }
  });
});

live('Access and a started launch’s pickup', () => {
  let owner: OwnerLaunchWorld;
  beforeAll(async () => {
    owner = await ownerLaunchWorld('access_launch_pickup');
  }, 180_000);
  afterAll(async () => {
    await owner?.fixture.drop();
  });

  it('the pickup is held to the run too', async () => {
    const taskId = await owner.ownersPlan(`Picked up ${randomUUID()}`);
    const credential = await owner.takenLaunch(taskId);
    applied(
      await owner.asAgent(
        'task.pickup',
        { operationId: randomUUID(), reservationId: await owner.reservationOn(taskId) },
        credential,
      ),
    );
    const [child] = await owner.fixture.db.admin.execute<{ readonly id: string }>(
      `select d.id from public.delegations d
         join public.task_launches l
           on l.business_id = d.business_id and l.delegation_id = d.parent_delegation_id
        where l.task_id = $1`,
      [taskId],
    );
    expect(await saidOf(owner.fixture.db.app, owner.fixture.business, child?.id ?? '')).toEqual({
      heldToRun: true,
      keys: ['task:read'],
    });
  });
});
