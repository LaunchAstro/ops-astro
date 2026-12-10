// SPDX-License-Identifier: AGPL-3.0-only
//
// Two owners reach event-trigger creation before either can see a committed
// trigger. Keep the first creation uncommitted until PostgreSQL reports that
// the second connection is waiting on it, then let both installs finish.

import { describe, expect, it } from 'vitest';
import { connectAsAdmin } from '../../packages/core-records/src/tenancy/database.ts';
import { GUARD, installStatements } from '../../scripts/ops/made-up-install.ts';
import { guardMadeUp } from '../../scripts/ops/made-up-only.ts';
import { createEmptyDatabase } from '../support/fresh-database.ts';
import { serverUrl } from './staging-no-production-data.fixture.ts';

describe.skipIf(serverUrl === undefined)('concurrent made-up event-trigger creation', () => {
  it('both creators complete after the first uncommitted trigger becomes visible', async () => {
    const db = await createEmptyDatabase({ part: 'concurrentwatch' });
    const url = new URL(serverUrl!);
    url.pathname = `/${db.name}`;
    const first = connectAsAdmin(url.toString(), { source: 'harness' });
    const second = connectAsAdmin(url.toString(), { source: 'harness' });
    let release!: () => void;
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    let firstInstall: Promise<unknown> | undefined;
    let secondInstall: Promise<unknown> | undefined;
    try {
      await guardMadeUp(db.admin);
      await db.admin.execute(`drop event trigger ${GUARD}`);
      const statement = installStatements('0'.repeat(64)).find((sql) =>
        sql.includes('create event trigger'),
      );
      expect(statement).toBeDefined();
      const [one] = await first.execute<{ pid: number }>('select pg_backend_pid() as pid');
      const [two] = await second.execute<{ pid: number }>('select pg_backend_pid() as pid');
      let created!: () => void;
      let failed!: (error: unknown) => void;
      const uncommitted = new Promise<void>((resolve, reject) => {
        created = resolve;
        failed = reject;
      });
      firstInstall = first.transaction(async (execute) => {
        await execute(statement!);
        created();
        await released;
      });
      void firstInstall.catch(failed);
      await uncommitted;
      // Handle the result immediately so a server rejection cannot become an
      // unhandled promise while the observer is checking the wait.
      secondInstall = second.execute(statement!).then(
        () => undefined,
        (error: unknown) => error,
      );
      await expect
        .poll(
          async () => {
            const [row] = await db.admin.execute<{ blockers: number[] }>(
              'select pg_blocking_pids($1) as blockers',
              [two!.pid],
            );
            return row?.blockers ?? [];
          },
          { timeout: 30_000 },
        )
        .toContain(one!.pid);
      release();
      await firstInstall;
      expect(
        await secondInstall,
        'the waiting creator must reuse the committed trigger',
      ).toBeUndefined();
      const triggers = await db.admin.execute<{ enabled: string }>(
        'select evtenabled as enabled from pg_event_trigger where evtname = $1',
        [GUARD],
      );
      expect(triggers).toEqual([{ enabled: 'A' }]);
    } finally {
      release();
      await Promise.allSettled([firstInstall, secondInstall]);
      await first.close();
      await second.close();
      await db.drop();
    }
  }, 60_000);
});
