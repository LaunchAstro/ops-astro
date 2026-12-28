// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: A verdict waits for a concurrent revision writer and then refuses the now-stale revision without evidence.
/* oxlint-disable max-lines-per-function -- keep the concurrent transaction and its cleanup together */

import { randomUUID } from 'node:crypto';
import { setTimeout as pause } from 'node:timers/promises';
import { describe, expect, it } from 'vitest';
import { connect, openPageReview } from '../../packages/core-records/src/index.ts';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import { codeOf } from '../commands/agent-fixture.ts';
import { ABOUT, PAGE } from './c35-world.ts';
import { agentVerdictWorld } from './agent-verdict-world.ts';

const serverUrl = databaseUrlFromEnvironment();

describe.skipIf(serverUrl === undefined)('review evidence behind a concurrent revision', () => {
  it('waits for the review lock and refuses evidence for the revision that became stale', async () => {
    const w = await agentVerdictWorld('revisionwait');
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
      blocker = blocking.withBusiness(w.world.business, async (tx) => {
        const opened = await openPageReview(tx, {
          taskId: w.taskA,
          pageUrl: PAGE,
          path: ABOUT,
          sourceRevision: randomUUID(),
          writer: { actorId: w.ava.actorId, personId: w.ava.personId, delegationId: null },
        });
        if ('code' in opened) throw new Error(opened.code);
        const [row] = await tx.query<{ pid: number }>('select pg_backend_pid() as pid');
        ready(Number(row?.pid));
        await released;
      });
      const pid = await held;
      pending = w.record(w.first);
      let waiting = false;
      for (let i = 0; i < 200 && !waiting; i++) {
        // oxlint-disable-next-line no-await-in-loop -- observe the real second-session wait
        const [row] = await w.world.db.admin.execute<{ waiting: boolean }>(
          `select exists(select 1 from pg_stat_activity where datname = current_database()
            and $1::int = any(pg_blocking_pids(pid))) as waiting`,
          [pid],
        );
        waiting = row?.waiting === true;
        // oxlint-disable-next-line no-await-in-loop -- bounded poll for the row lock
        if (!waiting) await pause(10);
      }
      expect(waiting).toBe(true);
      unlock();
      await blocker;
      expect(codeOf(await pending)).toBe('VERSION_STALE');
      expect(
        await w.world.db.admin.execute(
          'select id from public.review_astra_reviews where business_id = $1',
          [w.world.business],
        ),
      ).toEqual([]);
    } finally {
      unlock();
      await blocker;
      await pending;
      await blocking.close();
      await w.world.drop();
    }
  }, 120_000);
});
