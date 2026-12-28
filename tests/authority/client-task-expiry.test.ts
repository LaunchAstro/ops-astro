// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant isolation: Client task authority is re-evaluated after grant expiry, membership ending or a client move.
import { afterAll, beforeAll, expect, it as vitestIt } from 'vitest';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import { blockedBefore, holdRow, waitPast } from '../support/lock-wait-race.ts';
import { outcomeOf } from '../commands/time-world.ts';
import { clientTaskWorld, scopedMember, type ClientTaskWorld } from './client-task-scope-world.ts';

const serverUrl = databaseUrlFromEnvironment();
const it = serverUrl === undefined ? vitestIt.skip : vitestIt;
let w: ClientTaskWorld;
beforeAll(async () => {
  if (serverUrl !== undefined) w = await clientTaskWorld('clientscopeexpiry');
}, 180_000);
afterAll(async () => await w?.db.drop());

it.each(['time.start', 'time.log'] as const)(
  '%s refuses a client grant expiring while its task row is held',
  async (command) => {
    const { member, grant } = await scopedMember(w);
    const [expiry] = await w.db.admin.execute<{ readonly at: string }>(
      "update public.grants set expires_at = clock_timestamp() + interval '2 seconds' where id = $1 returning expires_at::text as at",
      [grant],
    );
    if (expiry === undefined) throw new Error('expiry missing');
    const held = await holdRow(w.db, 'select id from public.records where id = $1 for update', [
      w.task,
    ]);
    const writing = w.as(w.alpha, member, {
      command,
      taskId: w.task,
      ...(command === 'time.log' ? { duration: '5' } : {}),
    });
    let waitedLive = false;
    try {
      waitedLive = await blockedBefore(w.db, held, expiry.at);
      await waitPast(w.db, expiry.at);
    } finally {
      await held.letGo();
    }
    expect(waitedLive).toBe(true);
    expect(outcomeOf(await writing)).toEqual({ code: 'NOT_FOUND', names: [] });
    expect(await w.entries(w.task)).toEqual([]);
  },
  30_000,
);
