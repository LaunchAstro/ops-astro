// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite conformance: Xero contact id races (#2643), on separate connections with the schedule seen in pg_stat_activity: one ContactID set on two clients at once lands exactly once and the loser is refused UNIQUE_VALUE_TAKEN; a set and a clear of one client queue and their kept changes chain; a billing:manage grant lapsing while the set waits refuses it and writes nothing.
/* eslint-disable max-lines-per-function -- each race is one schedule, its steps in order */
//
// #2643, hardened: the races a money mapping must survive, each on separate
// connections (one pool per racer; the world's own pool holds one
// connection), each schedule seen in `pg_stat_activity`, never assumed after
// a sleep.
//
// 1. One ContactID set on two clients at once: the second queues on the
//    ContactID's key behind the first, then reads the first's row and is
//    refused UNIQUE_VALUE_TAKEN. Exactly one lands. (Without the key both
//    passed the check and the unique index decided; the attack suite's A2
//    shows why one retry there was not enough.)
// 2. A set and a clear of one client at once: they queue on the client row,
//    and the kept changes chain (each old id is the one before's new id) to
//    the id the record holds.
// 3. The caller's `billing:manage` lapses while its set waits on the client
//    row: the grant is asked again after the wait, so it is refused and
//    writes nothing.
// Every name and id is made up.

import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { describe, expect, it } from 'vitest';
import { connect, type Database } from '../../packages/core-records/src/index.ts';
import { executeCommand } from '../../packages/core-commands/src/commands/envelope.ts';
import { isCommandRefusal } from '../../packages/core-commands/src/commands/refusal.ts';
import type { VerifiedSubject } from '../../packages/core-records/src/index.ts';
import { serverUrl } from '../acceptance/world.ts';
import { harness, useClientsWorld } from '../authority/c32-clients-world.ts';
import { grantTo, enrol } from '../commands/fixture.ts';
import { hold, holdRow, waitPast, waiterOf, instantOf } from '../support/lock-wait-race.ts';
import { freshClient } from './client-record-world.ts';
import { atClient, contactId, idChangesOf, storedIds, xeroOf } from './xero-contact-id-world.ts';

useClientsWorld();

/** `record.set_external_id` on a pool of its own: the code it answered, `ok` when applied. */
async function setOn(
  pool: Database,
  presented: VerifiedSubject,
  recordId: string,
  sourceId: string | null,
): Promise<string> {
  const result = await executeCommand(pool, harness.world.alpha, presented, 'api', {
    command: 'record.set_external_id',
    operationId: randomUUID(),
    recordId,
    sourceSystem: 'xero',
    sourceId,
  });
  return isCommandRefusal(result) ? result.code : 'ok';
}

/**
 * How many backends of this database wait on a lock now, behind `pid`: on a
 * lock it holds, or queued behind one who does (a second waiter for a row
 * lock waits on the first waiter's tuple lock, not on the holder).
 */
async function waitersOn(pid: number): Promise<number> {
  const rows = await harness.world.db.admin.execute<{ readonly n: number }>(
    `with recursive behind (pid) as (
       select a.pid from pg_stat_activity a
        where a.datname = current_database() and a.wait_event_type = 'Lock'
          and $1::int = any(pg_blocking_pids(a.pid))
       union
       select a.pid from pg_stat_activity a join behind b on b.pid = any(pg_blocking_pids(a.pid))
        where a.datname = current_database() and a.wait_event_type = 'Lock')
     select count(*)::int as n from behind`,
    [pid],
  );
  return rows[0]?.n ?? 0;
}

async function untilWaiters(pid: number, n: number): Promise<void> {
  for (let attempt = 0; attempt < 500; attempt += 1) {
    // oxlint-disable-next-line no-await-in-loop -- polls, one look at a time
    if ((await waitersOn(pid)) >= n) return;
    // oxlint-disable-next-line no-await-in-loop -- polls, one look at a time
    await delay(10);
  }
  throw new Error(`never saw ${n} waiters: the schedule was not established`);
}

const pools = (): readonly [Database, Database] => [
  connect(harness.world.db.appUrl),
  connect(harness.world.db.appUrl),
];

describe.skipIf(serverUrl === undefined)('Xero contact id races', () => {
  it('one ContactID set on two clients at once: exactly one lands, the other is refused in plain words', async () => {
    const { world } = harness;
    const one = await freshClient('Race One');
    const two = await freshClient('Race Two');
    const id = contactId();
    const [first, second] = pools();
    // Writes to the identifier table wait while it is held in share mode: the
    // first racer waits there holding the ContactID's key, the second queues on it.
    const table = await hold(world.db, async (execute) => {
      await execute('lock table public.record_external_ids in share mode');
    });
    try {
      const racing = [
        setOn(first, world.ada.presented, one.id, id),
        setOn(second, world.ada.presented, two.id, id),
      ];
      await untilWaiters(table.pid, 2);
      await table.letGo();
      const codes = await Promise.all(racing);
      expect(codes.toSorted()).toEqual(['UNIQUE_VALUE_TAKEN', 'ok']);
      const holders = await world.db.admin.execute<{ record_id: string }>(
        'select record_id::text from public.record_external_ids where source_id = $1',
        [id],
      );
      expect(holders).toHaveLength(1);
      const winner = codes[0] === 'ok' ? one.id : two.id;
      expect(holders[0]?.record_id).toBe(winner);
      expect(await idChangesOf(winner === one.id ? two.id : one.id)).toEqual([]);
    } finally {
      await table.letGo();
      await Promise.all([first.close(), second.close()]);
    }
  });

  it('a set and a clear of one client at once queue on the client row, and the kept changes chain to what it holds', async () => {
    const { world } = harness;
    const client = await freshClient('Set Clear Race');
    const id = contactId();
    const [first, second] = pools();
    const held = await holdRow(world.db, 'select id from public.clients where id = $1 for update', [
      client.id,
    ]);
    try {
      const racing = [
        setOn(first, world.ada.presented, client.id, id),
        setOn(second, world.ada.presented, client.id, null),
      ];
      await untilWaiters(held.pid, 2);
      await held.letGo();
      expect(await Promise.all(racing)).toEqual(['ok', 'ok']);
    } finally {
      await held.letGo();
      await Promise.all([first.close(), second.close()]);
    }
    const changes = await idChangesOf(client.id);
    let holds: string | null = null;
    for (const change of changes) {
      expect(change.from).toBe(holds);
      holds = change.to;
    }
    expect((await xeroOf(client.id)).map((one) => one.sourceId)).toEqual(
      holds === null ? [] : [holds],
    );
  });

  it('a caller whose billing:manage lapses while its set waits on the client row is refused and writes nothing', async () => {
    const { world } = harness;
    const client = await freshClient('Lapsing Grant Clinic');
    const tilly = await enrol(world.db.app, world.alpha, 'tilly');
    const grantId = await world.db.app.withBusiness(
      world.alpha,
      async (tx) => await grantTo(tx, tilly, 'manage', atClient(client.id), false, 'billing'),
    );
    await world.db.admin.execute(
      "update public.grants set expires_at = clock_timestamp() + interval '3 seconds' where id = $1",
      [grantId],
    );
    const deadline = await instantOf(
      world.db,
      'select expires_at::text as at from public.grants where id = $1',
      [grantId],
    );
    const [pool, spare] = pools();
    const held = await holdRow(world.db, 'select id from public.clients where id = $1 for update', [
      client.id,
    ]);
    const before = await storedIds();
    try {
      const setting = setOn(pool, tilly.presented, client.id, contactId());
      await waiterOf(world.db, held);
      await waitPast(world.db, deadline);
      await held.letGo();
      expect(await setting).toBe('SCOPE_NOT_GRANTED');
    } finally {
      await held.letGo();
      await Promise.all([pool.close(), spare.close()]);
    }
    expect(await storedIds()).toEqual(before);
  });
});
