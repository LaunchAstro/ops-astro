// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: A capability projection drops expired grants after its identity wait, and a launch take hands over nothing after its task-read grant expires.

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import { holdRow, instantOf, waiterOf, waitPast } from '../support/lock-wait-race.ts';
import { aiWorld, type AiWorld } from './ai-assign-world.ts';
import { codeOf } from './agent-fixture.ts';
import { launchOf, launchedTask, take } from './take-launch-world.ts';

const serverUrl = databaseUrlFromEnvironment();
let w: AiWorld;
beforeAll(async () => {
  if (serverUrl !== undefined) w = await aiWorld('projection_last');
}, 180_000);
afterAll(async () => {
  await w?.world.drop();
});

async function expiresInLoginWait(grantId: string, start: () => ReturnType<typeof take>) {
  const world = w.world;
  const deadline = await instantOf(
    world.db,
    "update public.grants set expires_at = clock_timestamp() + interval '2 seconds' where id = $1 returning expires_at::text as at",
    [grantId],
  );
  const held = await holdRow(
    world.db,
    'select actor_id from public.actor_logins where business_id = $1 and actor_id = $2 for no key update',
    [world.business, world.agentActorId],
  );
  const pending = start();
  let answer;
  try {
    await waiterOf(world.db, held);
    await waitPast(world.db, deadline);
  } finally {
    await held.letGo();
    answer = await pending;
  }
  return answer;
}

it.skipIf(serverUrl === undefined)(
  'capabilities omit a write grant that expires during the final login wait',
  async () => {
    const person = await w.world.decider('capabilities');
    const pickup = await w.world.pickUp(person, 'capabilities after the last wait');
    const answer = await expiresInLoginWait(
      person.grants.write,
      async () =>
        await w.world.asAgent(
          {
            command: 'session.capabilities',
            operationId: randomUUID(),
          },
          pickup.credential,
        ),
    );
    expect(codeOf(answer)).toBe('not-a-refusal');
    if (!('detail' in answer)) throw new Error('capabilities were refused');
    const grants = answer.detail['grants'];
    expect(grants).toContainEqual({ collection: 'task', action: 'read' });
    expect(grants).not.toContainEqual({ collection: 'task', action: 'write' });
  },
  30_000,
);

it.skipIf(serverUrl === undefined)(
  'taking a launch hands over no credential when task read expires during the final login wait',
  async () => {
    const taskId = await launchedTask(w, 'launch authority after the last wait');
    const before = await launchOf(w, taskId);
    const answer = await expiresInLoginWait(w.p.grants.read, async () => await take(w, before.id));
    expect(codeOf(answer)).toBe('DELEGATION_NARROWED');
    expect(await launchOf(w, taskId)).toEqual(before);
    expect(JSON.stringify(answer)).not.toContain('credential');
  },
  30_000,
);
