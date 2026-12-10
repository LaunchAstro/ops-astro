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
  type Migration,
} from '../../packages/core-records/src/tenancy/migrate.ts';
import { createEmptyDatabase, type EmptyDatabase } from './fresh-database.ts';
import { gate } from './lock-waits.ts';
import { privatePostgres, type PrivatePostgres } from './private-postgres.ts';

interface RoleLock {
  readonly locktype: string;
  readonly database: number;
  readonly catalogue: string;
  readonly rolname: string;
  readonly mode: string;
}
interface Resources {
  readonly cluster: PrivatePostgres;
  readonly observer: AdminConnection;
  readonly made: EmptyDatabase[];
}
interface Control extends Resources {
  readonly first: EmptyDatabase;
  readonly second: EmptyDatabase;
  readonly prefix: readonly Migration[];
}
const BOUNDED = { lockTimeoutMs: 1000, lockAttempts: 2, lockPauseMs: 0 };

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

async function dropControl({ observer, made, cluster }: Resources): Promise<void> {
  try {
    await observer.close();
    for (const db of made.toReversed()) {
      // oxlint-disable-next-line no-await-in-loop -- drop each database before its owning cluster
      await db.drop();
    }
  } finally {
    cluster.close();
  }
}

async function createControl(serverUrl: string): Promise<Control> {
  const prefix = readMigrations('migrations').filter((m) => m.version.slice(0, 4) <= '0008');
  const cluster = await privatePostgres(serverUrl);
  const resources: Resources = { cluster, observer: connectAsAdmin(cluster.url), made: [] };
  try {
    // Commit role creation first, so the control reaches COMMENT's object
    // lock rather than the distinct first-role-creation transactionid race.
    const warm = await createEmptyDatabase({ serverUrl: cluster.url, part: 'rolewarm' });
    resources.made.push(warm);
    await applyMigrations(warm.admin, prefix);
    const first = await createEmptyDatabase({ serverUrl: cluster.url, part: 'roleheld' });
    resources.made.push(first);
    const second = await createEmptyDatabase({ serverUrl: cluster.url, part: 'rolewait' });
    resources.made.push(second);
    return { ...resources, first, second, prefix };
  } catch (error) {
    await dropControl(resources);
    throw error;
  }
}

async function holdMigration({ first, prefix }: Control) {
  const held = gate();
  const release = gate();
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
  const running = applyMigrations(holder, prefix);
  try {
    await Promise.race([held.promise, running]);
    return { running, release: release.release };
  } catch (error) {
    release.release();
    await Promise.allSettled([running]);
    throw error;
  }
}

async function expectSharedRefusal({ second, prefix, observer }: Control): Promise<void> {
  const competing = applyMigrations(second.admin, prefix, BOUNDED).catch((error: unknown) => error);
  try {
    expect(await waitingRoleLock(observer, second.name)).toEqual([
      {
        locktype: 'object',
        database: 0,
        catalogue: 'pg_authid',
        rolname: 'ops_astro_worker',
        mode: 'ShareUpdateExclusiveLock',
      },
    ]);
    expect(await competing).toBeInstanceOf(MigrationLockTimeout);
    expect(
      await second.admin.execute(
        `select to_regclass('ops.schema_migrations') ledger, to_regclass('public.businesses') businesses`,
      ),
    ).toEqual([{ ledger: null, businesses: null }]);
  } finally {
    await competing;
  }
}

async function expectIsolatedMigration(control: Control, serverUrl: string): Promise<void> {
  const isolated = await createEmptyDatabase({ serverUrl, part: 'roleapart' });
  control.made.push(isolated);
  expect(new URL(serverUrl).host === new URL(control.cluster.url).host).toBe(false);
  expect((await applyMigrations(isolated.admin, control.prefix, BOUNDED)).applied).toEqual(
    control.prefix.map((m) => m.version),
  );
  const [stillHeld] = await control.observer.execute<{ held: boolean }>(
    `select exists (select from pg_locks l join pg_stat_activity a on a.pid = l.pid
      where a.datname = $1 and l.granted and l.locktype = 'object'
        and l.database = 0 and l.classid = 'pg_authid'::regclass) held`,
    [control.first.name],
  );
  expect(stillHeld?.held).toBe(true);
}

async function runContention(serverUrl: string, configuredUrl: string): Promise<void> {
  const named = process.env['SUITE_PART'];
  const control = await createControl(serverUrl);
  try {
    const holding = await holdMigration(control);
    try {
      await expectSharedRefusal(control);
      if (named === undefined) await expectIsolatedMigration(control, serverUrl);
      holding.release();
      const versions = control.prefix.map((m) => m.version);
      expect((await holding.running).applied).toEqual(versions);
      expect(
        (await applyMigrations(control.second.admin, control.prefix, BOUNDED)).applied,
      ).toEqual(versions);
      expect(
        new URL(serverUrl).host === new URL(configuredUrl).host,
        'only named conformance reuses the configured cluster',
      ).toBe(named !== undefined);
    } finally {
      holding.release();
      await Promise.allSettled([holding.running]);
    }
  } finally {
    await dropControl(control);
  }
}

export function migrationRoleContention(
  serverUrl: string | undefined,
  configuredUrl: string | undefined,
): void {
  describe.skipIf(serverUrl === undefined)('migration fixture cluster isolation', () => {
    it('bounds shared-role contention and isolates grouped migrations while another real migration is held', async () => {
      if (serverUrl === undefined || configuredUrl === undefined)
        throw new Error('no configured test server');
      await runContention(serverUrl, configuredUrl);
    }, 120_000);
  });
}
