// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: Client archive race (#2209): a link holding the client for share makes the archive wait and count it (CLIENT_HAS_OPEN_TASKS); an archive holding it for update makes the link wait and refuse NOT_FOUND. No open task is left on an archived client.
//
// A task linked to a client and that client archived, at once (#2209). The
// archive locks the client's row `for update` before it counts open tasks; a
// link reads the row `for share` (`isClientLive`) in the transaction that
// writes it. Each case holds one side open on a connection of its own, sends
// the other through the real API, reads from pg_locks that it waits on the
// holder, then lets the holder commit:
//
// - the link first: the archive waits, then counts the linked task and is
//   refused CLIENT_HAS_OPEN_TASKS;
// - the archive first: the link waits, then finds the client archived and is
//   refused NOT_FOUND, writing nothing.
//
// Either way no open task is left on an archived client. Every name is made up.

import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  archiveClient,
  isClientLive,
  slotOf,
  TASK_SPINE,
} from '../../packages/core-records/src/index.ts';
import { blockedIn, holdApp } from '../api/carried-exchange-fixture.ts';
import { serverUrl } from '../acceptance/world.ts';
import { as, createClient, harness, outcome, useClientsWorld } from './c32-clients-world.ts';

useClientsWorld();

const CLIENT = slotOf(TASK_SPINE, 'client');
// The world's own fresh database, the one its API serves; never the run's base URL.
const appUrl = (): string => harness.world.db.appUrl;

const clientOf = async (taskId: string): Promise<string | null> => {
  const rows = await harness.world.db.admin.execute<{ readonly client: string | null }>(
    `select ${CLIENT}::text as client from public.records where business_id = $1 and id = $2`,
    [harness.world.alpha, taskId],
  );
  return rows[0]?.client ?? null;
};

const archivedAt = async (clientId: string): Promise<boolean> => {
  const rows = await harness.world.db.admin.execute<{ readonly archived: boolean }>(
    'select archived_at is not null as archived from public.clients where id = $1',
    [clientId],
  );
  return rows[0]?.archived === true;
};

describe.skipIf(serverUrl === undefined)('a client link and an archive at once', () => {
  it('the link first: the archive waits for it, counts the task and is refused', async () => {
    const client = await createClient(`Racing Clinic ${randomUUID().slice(0, 6)}`);
    const task = await harness.freshTask('a task linked while its client is archived');
    const held = await holdApp(appUrl(), harness.world.alpha, async (tx) => {
      expect(await isClientLive(tx, client), 'live before the archive').toBe(true);
    });
    const archive = as('/client/archive', { operationId: randomUUID(), clientId: client });
    await blockedIn(harness.world.db.admin, 'for update', -1);
    // The link's own write, in the transaction that read the client for share.
    // Through `data`, as task.set_party writes it: the slot trigger rebuilds
    // every slot from `data`, so a slot column written directly never lands.
    await held.letGo(async (tx) => {
      const linked = await tx.query<{ readonly client: string | null }>(
        `update public.records set data = jsonb_set(data, '{client}', to_jsonb($3::text))
          where business_id = $1 and id = $2 returning ${CLIENT}::text as client`,
        [tx.businessId, task.id, client],
      );
      expect(linked, 'the link landed').toEqual([{ client }]);
    });
    const answer = await archive;
    expect(outcome(answer)).toEqual({ status: 409, code: 'CLIENT_HAS_OPEN_TASKS' });
    expect(JSON.stringify(answer.body)).toContain('1 open task');
    expect(await archivedAt(client)).toBe(false);
    expect(await clientOf(task.id)).toBe(client);
  });

  it('the archive first: the link waits for it, finds the client archived and writes nothing', async () => {
    const client = await createClient(`Closing Clinic ${randomUUID().slice(0, 6)}`);
    const task = await harness.freshTask('a task linked after its client is archived');
    const held = await holdApp(appUrl(), harness.world.alpha, async (tx) => {
      const done = await archiveClient(tx, client, String(harness.world.ada.actorId));
      expect(done.ok, 'the held archive').toBe(true);
    });
    const link = harness.asPerson('task.set_party', {
      operationId: randomUUID(),
      recordId: task.id,
      expectedRevision: task.revision,
      fields: { client },
    });
    await blockedIn(harness.world.db.admin, 'for share');
    await held.letGo();
    const answer = await link;
    expect(outcome(answer)).toEqual({ status: 404, code: 'NOT_FOUND' });
    expect(answer.body['names']).toEqual(['client']);
    expect(await archivedAt(client)).toBe(true);
    expect(await clientOf(task.id)).toBeNull();
  });
});
