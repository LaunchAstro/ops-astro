// SPDX-License-Identifier: AGPL-3.0-only
import { setTimeout as pause } from 'node:timers/promises';
import { describe, expect, it } from 'vitest';
import {
  connectAsAdmin,
  type AdminConnection,
} from '../../packages/core-records/src/tenancy/database.ts';
import {
  applyMigrations,
  MigrationLockTimeout,
  readMigrations,
} from '../../packages/core-records/src/tenancy/migrate.ts';
import { createEmptyDatabase, type EmptyDatabase } from './fresh-database.ts';
import { gate } from './lock-waits.ts';
import { privatePostgres } from './private-postgres.ts';

interface RoleLock {
  readonly locktype: string;
  readonly database: number;
  readonly catalogue: string;
  readonly rolname: string;
  readonly mode: string;
}

async function waitingRoleLock(
  observer: AdminConnection,
  database: string,
): Promise<readonly RoleLock[]> {
  for (let attempt = 0; attempt < 500; attempt += 1) {
    // oxlint-disable-next-line no-await-in-loop -- observe the actual wait before asserting its outcome
    const locks = await observer.execute<RoleLock>(
      `select l.locktype, l.database::int, l.classid::regclass::text catalogue, r.rolname, l.mode
       from pg_stat_activity a join pg_locks l on l.pid = a.pid and not l.granted
       join pg_roles r on l.classid = 'pg_authid'::regclass and r.oid = l.objid
       where a.datname = $1 and l.locktype = 'object'`,
      [database],
    );
    if (locks.length > 0) return locks;
    // oxlint-disable-next-line no-await-in-loop -- poll the server, not an assumed sleep interval
    await pause(10);
  }
  throw new Error('the competing migration never reached the shared role object lock');
}

export function migrationRoleContention(
  serverUrl: string | undefined,
  configuredUrl: string | undefined,
): void {
  describe.skipIf(serverUrl === undefined)('migration fixture cluster isolation', () => {
    it('bounds shared-role contention and isolates grouped migrations while another real migration is held', async () => {
      if (serverUrl === undefined || configuredUrl === undefined)
        throw new Error('no configured test server');
      const named = process.env['SUITE_PART'];
      // Named suites already own their exclusive measured fixture. Grouped
      // runs need a separate control cluster to keep the deliberate lock private.
      const cluster = await privatePostgres(serverUrl);
      const prefix = readMigrations('migrations').filter((m) => m.version.slice(0, 4) <= '0008');
      const made: EmptyDatabase[] = [];
      const held = gate();
      const release = gate();
      const runs: Promise<unknown>[] = [];
      const observer = connectAsAdmin(cluster.url);
      try {
        // Commit role creation first, so the control reaches COMMENT's object
        // lock rather than the distinct first-role-creation transactionid race.
        const warm = await createEmptyDatabase({ serverUrl: cluster.url, part: 'rolewarm' });
        made.push(warm);
        await applyMigrations(warm.admin, prefix);
        const first = await createEmptyDatabase({ serverUrl: cluster.url, part: 'roleheld' });
        made.push(first);
        const second = await createEmptyDatabase({ serverUrl: cluster.url, part: 'rolewait' });
        made.push(second);
        const holder: AdminConnection = {
          ...first.admin,
          transaction: async (body, options) =>
            await first.admin.transaction(
              async (execute) =>
                await body(async <Row>(text: string, parameters?: readonly unknown[]) => {
                  const rows = await execute<Row>(text, parameters);
                  if (text.startsWith('comment on role ops_astro_worker')) {
                    held.release();
                    await release.promise;
                  }
                  return rows;
                }),
              options,
            ),
        };
        const holding = applyMigrations(holder, prefix);
        runs.push(holding);
        await Promise.race([held.promise, holding]);
        const bounded = { lockTimeoutMs: 1000, lockAttempts: 2, lockPauseMs: 0 };
        const competing = applyMigrations(second.admin, prefix, bounded).catch(
          (error: unknown) => error,
        );
        runs.push(competing);
        expect(await waitingRoleLock(observer, second.name)).toEqual([
          {
            locktype: 'object',
            database: 0,
            catalogue: 'pg_authid',
            rolname: 'ops_astro_worker',
            mode: 'ShareUpdateExclusiveLock',
          },
        ]);
        const refused = await competing;
        expect(refused).toBeInstanceOf(MigrationLockTimeout);
        expect(
          await second.admin.execute(
            `select to_regclass('ops.schema_migrations') ledger, to_regclass('public.businesses') businesses`,
          ),
        ).toEqual([{ ledger: null, businesses: null }]);

        if (named === undefined) {
          const isolated = await createEmptyDatabase({ serverUrl, part: 'roleapart' });
          made.push(isolated);
          expect(new URL(serverUrl).host === new URL(cluster.url).host).toBe(false);
          expect((await applyMigrations(isolated.admin, prefix, bounded)).applied).toEqual(
            prefix.map((m) => m.version),
          );
          const [stillHeld] = await observer.execute<{ held: boolean }>(
            `select exists (select from pg_locks l join pg_stat_activity a on a.pid = l.pid
            where a.datname = $1 and l.granted and l.locktype = 'object'
              and l.database = 0 and l.classid = 'pg_authid'::regclass) held`,
            [first.name],
          );
          expect(stillHeld?.held).toBe(true);
        }
        release.release();
        expect((await holding).applied).toEqual(prefix.map((m) => m.version));
        expect((await applyMigrations(second.admin, prefix, bounded)).applied).toEqual(
          prefix.map((m) => m.version),
        );
        // Assert addresses only. A failed assertion must not print passwords.
        expect(
          new URL(serverUrl).host === new URL(configuredUrl).host,
          'only named conformance reuses the configured cluster',
        ).toBe(named !== undefined);
      } finally {
        release.release();
        await Promise.allSettled(runs);
        try {
          await observer.close();
          for (const db of made.toReversed()) {
            // oxlint-disable-next-line no-await-in-loop -- close each database before its owning cluster
            await db.drop();
          }
        } finally {
          cluster.close();
        }
      }
    }, 120_000);
  });
}
