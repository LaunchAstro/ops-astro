// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: Lease and review-grant expiry during a real second-connection audit wait roll back the verdict.
/* oxlint-disable max-lines-per-function -- each database workflow keeps its setup, assertions and cleanup together */

import { describe, expect, it } from 'vitest';
import { setTimeout as pause } from 'node:timers/promises';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import { connect, advisoryLock } from '../../packages/core-records/src/tenancy/database.ts';
import { codeOf } from '../commands/agent-fixture.ts';
import { agentVerdictWorld } from './agent-verdict-world.ts';

const serverUrl = databaseUrlFromEnvironment();

describe.skipIf(serverUrl === undefined)('review run evidence after the final audit wait', () => {
  it.each(['lease', 'review grant'] as const)(
    'rolls the verdict back when its %s expires during the wait',
    async (expires) => {
      const w = await agentVerdictWorld('reviewwait');
      const blocking = connect(w.world.db.appUrl);
      let unlock!: () => void;
      let ready!: (pid: number) => void;
      const held = new Promise<number>((resolve) => {
        ready = resolve;
      });
      const released = new Promise<void>((resolve) => {
        unlock = resolve;
      });
      let blocker: Promise<void> | undefined;
      let pending: ReturnType<typeof w.record> | undefined;
      try {
        const [deadline] = await w.world.db.admin.execute<{ at: string }>(
          "select (clock_timestamp() + interval '4 seconds')::text as at",
        );
        if (expires === 'lease') {
          await w.world.db.admin.execute('update public.leases set expires_at = $1 where id = $2', [
            deadline?.at,
            w.leaseId,
          ]);
        } else {
          await w.world.db.admin.execute(
            `update public.grants set expires_at = $1
          where business_id = $2 and subject_id = $3 and collection = 'review' and action = 'write'`,
            [deadline?.at, w.world.business, w.ava.personId],
          );
        }
        blocker = blocking.withBusiness(w.world.business, async (tx) => {
          await advisoryLock(tx, w.world.business.toLowerCase());
          const [row] = await tx.query<{ pid: number }>('select pg_backend_pid() as pid');
          ready(Number(row?.pid));
          await released;
        });
        const pid = await held;
        pending = w.record(w.first);
        let waiting = false;
        for (let i = 0; i < 200 && !waiting; i++) {
          // oxlint-disable-next-line no-await-in-loop -- observe the actual database wait
          const [row] = await w.world.db.admin.execute<{ waiting: boolean }>(
            `select exists(select 1 from pg_stat_activity where datname = current_database()
            and $1::int = any(pg_blocking_pids(pid))) as waiting`,
            [pid],
          );
          waiting = row?.waiting === true;
          // oxlint-disable-next-line no-await-in-loop -- bounded poll until the lock is observed
          if (!waiting) await pause(10);
        }
        expect(waiting, 'the verdict reached the audit lock on another connection').toBe(true);
        await w.world.db.admin.execute(
          'select pg_sleep(greatest(0, extract(epoch from $1::timestamptz - clock_timestamp())) + 0.05)',
          [deadline?.at],
        );
        unlock();
        await blocker;
        const answer = await pending;
        expect(codeOf(answer)).toBe(
          expires === 'lease' ? 'LEASE_NOT_OWNED' : 'DELEGATION_NARROWED',
        );
        const rows = await w.world.db.admin.execute(
          'select id from public.review_astra_reviews where business_id = $1',
          [w.world.business],
        );
        expect(rows).toEqual([]);
      } finally {
        unlock();
        await blocker;
        await pending;
        await blocking.close();
        await w.world.drop();
      }
    },
    120_000,
  );
});
