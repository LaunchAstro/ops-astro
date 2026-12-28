// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: Each test uses its own person, task, delegation and expiring grant in a disposable database.
/* oxlint-disable no-loop-func -- each case owns its operation and held grant */

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import { holdRow, instantOf, waiterOf, waitPast } from '../support/lock-wait-race.ts';
import { agentWorld, codeOf, type AgentWorld } from './agent-fixture.ts';
import { docsRowCount, idOf, mintDocsDelegation } from './docs-agent-support.ts';
import { grantTo } from './fixture.ts';
import { WHOLE } from './time-world.ts';

const serverUrl = databaseUrlFromEnvironment();
const MARK = `docs-private-${randomUUID()}`;
let world: AgentWorld;
let folderId: string;
let pageId: string;

beforeAll(async () => {
  if (serverUrl === undefined) return;
  world = await agentWorld('docs_last', 'docs-last-check');
  const author = await world.decider('author');
  await world.db.app.withBusiness(world.business, async (tx) => {
    await grantTo(tx, author, 'write', WHOLE, false, 'docs');
  });
  const person = async (body: Record<string, unknown>) =>
    await world.asPerson(author, { ...body, operationId: randomUUID() });
  folderId = idOf(await person({ command: 'docs.create_folder', name: MARK }), 'folderId');
  pageId = idOf(
    await person({ command: 'docs.create_page', folderId, title: MARK, body: MARK }),
    'pageId',
  );
}, 180_000);
afterAll(async () => {
  await world?.drop();
});

const CALLS = [
  { command: 'docs.tree', action: 'read' },
  { command: 'docs.page', action: 'read' },
  { command: 'docs.create_folder', action: 'write' },
  { command: 'docs.create_page', action: 'write' },
  { command: 'docs.update_page', action: 'write' },
] as const;

function fieldsFor(command: (typeof CALLS)[number]['command']) {
  return command === 'docs.page'
    ? { pageId }
    : command === 'docs.create_folder'
      ? { name: `${MARK}-${randomUUID()}` }
      : command === 'docs.create_page'
        ? { folderId, title: MARK, body: MARK }
        : command === 'docs.update_page'
          ? { pageId, expectedVersion: 1, body: MARK }
          : {};
}

describe.skipIf(serverUrl === undefined)('Docs business authority at the last wait', () => {
  for (const call of CALLS) {
    it(`${call.command} refuses an expired business grant even when its task grant stands`, async () => {
      const person = await world.decider(call.command);
      const grantId = await world.db.app.withBusiness(
        world.business,
        async (tx) => await grantTo(tx, person, call.action, WHOLE, false, 'docs'),
      );
      const task = await world.pickUp(person, call.command);
      await world.db.app.withBusiness(world.business, async (tx) => {
        await grantTo(tx, person, call.action, { kind: 'record', id: task.taskId }, false, 'docs');
      });
      const delegation = await mintDocsDelegation(world, person, task.taskId, ['docs'], true, [
        call.action,
      ]);
      const before = await docsRowCount(world);
      const deadline = await instantOf(
        world.db,
        "update public.grants set expires_at = clock_timestamp() + interval '2 seconds' where id = $1 returning expires_at::text as at",
        [grantId],
      );
      const hold = await holdRow(
        world.db,
        'select actor_id from public.actor_logins where business_id = $1 and actor_id = $2 for no key update',
        [world.business, world.agentActorId],
      );
      const operationId = randomUUID();
      const fields = fieldsFor(call.command);
      const pending = world.asAgent(
        { command: call.command, taskId: task.taskId, operationId, ...fields },
        delegation.credential,
      );
      let answer;
      try {
        await waiterOf(world.db, hold);
        await waitPast(world.db, deadline);
      } finally {
        await hold.letGo();
        answer = await pending;
      }
      expect(codeOf(answer)).toBe('SCOPE_NOT_GRANTED');
      expect(JSON.stringify(answer)).not.toContain(MARK);
      expect(await docsRowCount(world)).toBe(before);
      expect(await world.auditFor(operationId)).not.toContainEqual({
        outcome: 'applied',
        code: null,
      });
    }, 30_000);
  }
});
