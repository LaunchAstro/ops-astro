// SPDX-License-Identifier: AGPL-3.0-only
// S0-1a, staging's migrate window: on a marked made-up database the migrate
// run vouches for its own writes, so a reviewed migration that backfills a
// tenant table leaves staging's preflight passing. The guard still notes every
// other owner write: one after the run, one on the run's session outside its
// transactions, and one on another session that sets the tag's settings by
// hand. The tag never shows in an error, and a database the guard never stood
// on (production) gets nothing of the guard's.

import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { inspect } from 'node:util';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  createEmptyDatabase,
  createFreshDatabase,
  type EmptyDatabase,
  type FreshDatabase,
} from '../support/fresh-database.ts';
import {
  connectAsAdmin,
  type AdminConnection,
} from '../../packages/core-records/src/tenancy/database.ts';
import {
  applyMigrations,
  readMigrations,
} from '../../packages/core-records/src/tenancy/migrate.ts';
import { vouchForMigrations } from '../../scripts/ops/made-up-migrate.ts';
import { madeUpSeedSigns, markMadeUp, productionSigns } from '../../scripts/ops/made-up-only.ts';
import { stagingSigns } from '../../scripts/ops/deploy.ts';
import { businessRow, serverUrl } from './staging-no-production-data.fixture.ts';

const MIGRATE = new URL('../../scripts/db-migrate.mjs', import.meta.url).pathname;
/** A migration that backfills a tenant table for every business that has settings. */
const BACKFILL = '20261018050000_single_operator_launch';
const RECORD = 'it holds a record the seed cannot vouch for';
const BUSINESS = 'it holds a business the seed did not make';

/** The owner's URL for one throwaway database on the test server. */
function ownerUrl(name: string): string {
  const url = new URL(serverUrl ?? '');
  url.pathname = `/${name}`;
  return url.toString();
}

/** The real migrate command, as a staging migrate window runs it. */
function migrateCommand(url: string): { status: number | null; out: string } {
  const result = spawnSync(process.execPath, [MIGRATE], {
    encoding: 'utf8',
    env: { ...process.env, DATABASE_ADMIN_URL: url },
  });
  return { status: result.status, out: `${result.stdout}${result.stderr}` };
}

/** Staging's own preflight, on one database. */
async function stagingSignsOn(name: string): Promise<string[]> {
  vi.stubEnv('DATABASE_ADMIN_URL', ownerUrl(name));
  return await stagingSigns();
}

/**
 * Staging as it stood before the backfill: migrated to the one before it,
 * with a made-up business that has a setting, then marked.
 */
async function stagingBeforeTheBackfill(): Promise<{ db: EmptyDatabase; businessId: string }> {
  const db = await createEmptyDatabase({ part: 's01m' });
  const migrations = readMigrations('migrations');
  const at = migrations.findIndex((migration) => migration.version === BACKFILL);
  expect(at).toBeGreaterThan(0);
  await applyMigrations(db.admin, migrations.slice(0, at));
  const businessId = await businessRow(db.admin, 'alpha');
  await db.admin.execute(
    `insert into public.business_settings
       (business_id, id, key, label, value_type, value, write_mode, owning_operation)
     values ($1, $2, 'made_up_flag', 'Made-up flag', 'boolean', 'true'::jsonb, 'operation',
             array['settings.set_made_up_flag'])`,
    [businessId, randomUUID()],
  );
  await markMadeUp(db.admin, [businessId]);
  expect(await productionSigns(db.admin)).toStrictEqual([]);
  return { db, businessId };
}

describe.skipIf(serverUrl === undefined)('S0-1 staging migrate: the migrate run', () => {
  let staging: { db: EmptyDatabase; businessId: string };

  beforeAll(async () => {
    staging = await stagingBeforeTheBackfill();
  }, 240_000);
  afterEach(() => {
    vi.unstubAllEnvs();
  });
  afterAll(async () => {
    await staging?.db.drop();
  });

  it('a migration that backfills a tenant table on a marked database applies, and staging then passes its preflight', async () => {
    const { db, businessId } = staging;
    await db.closeSessions();
    const result = migrateCommand(ownerUrl(db.name));
    expect(result.status, result.out).toBe(0);
    expect(result.out).toContain(`db-migrate: ${BACKFILL} applied`);
    const [row] = await db.admin.execute<{ n: number }>(
      `select count(*)::int as n from public.business_settings
        where business_id = $1 and key = 'single_operator_mode'`,
      [businessId],
    );
    expect(row?.n).toBe(1);
    expect(await stagingSignsOn(db.name)).toStrictEqual([]);
  });

  it('an owner write after the migrate run is still a record the seed cannot vouch for', async () => {
    const { db, businessId } = staging;
    await db.admin.execute(
      `update public.business_settings set label = 'Changed by hand'
        where business_id = $1 and key = 'single_operator_mode'`,
      [businessId],
    );
    expect(await stagingSignsOn(db.name)).toStrictEqual([RECORD]);
  });
});

describe.skipIf(serverUrl === undefined)('S0-1 staging migrate: the migrate tag', () => {
  let marked: FreshDatabase;

  beforeAll(async () => {
    marked = await createFreshDatabase({ part: 's01t' });
  }, 120_000);
  afterAll(async () => {
    await marked?.drop();
  });

  it("vouches only inside the migrate run's own transactions, on its own session", async () => {
    await vouchesOnlyItsOwnTransactions(marked);
  });

  it('a failure while setting the migrate tag never carries the tag in its error', async () => {
    await markMadeUp(marked.admin, []);
    for (const failing of ["set_config('ops_astro.seeder'", "set_config('ops_astro.writer'"])
      // oxlint-disable-next-line no-await-in-loop -- one failing statement at a time
      await failureCarriesNoTag(marked, failing);
  });

  it('on a database the guard never stood on, the migrate run leaves no trace of the guard', async () => {
    const plain = await createFreshDatabase({ part: 's01u' });
    try {
      await plain.closeSessions();
      const result = migrateCommand(ownerUrl(plain.name));
      expect(result.status, result.out).toBe(0);
      expect(await madeUpSeedSigns(plain.admin)).toStrictEqual([]);
    } finally {
      await plain.drop();
    }
  });
});

/** A business update: through the run's transaction, outside it, then by hand elsewhere. */
async function vouchesOnlyItsOwnTransactions(db: FreshDatabase): Promise<void> {
  const businessId = await businessRow(db.admin, 'alpha');
  await markMadeUp(db.admin, [businessId]);
  const rename = 'update public.businesses set name = $2 where id = $1';
  const session = connectAsAdmin(ownerUrl(db.name), { source: 'migration' });
  try {
    const vouched = await vouchForMigrations(session);
    await vouched.transaction(async (execute) => {
      await execute(rename, [businessId, 'Alpha']);
    });
    expect(await productionSigns(db.admin)).toStrictEqual([]);
    await session.execute(rename, [businessId, 'Alpha outside']);
    expect(await productionSigns(db.admin)).toStrictEqual([BUSINESS]);
    await db.admin.execute('delete from ops_astro_made_up.untrusted');
    // Another owner session, while the run's is still open, sets both by hand.
    await db.admin.transaction(async (execute) => {
      await execute(
        `select set_config('ops_astro.seeder', 'guess', false),
                set_config('ops_astro.writer', 'guess', true)`,
      );
      await execute(rename, [businessId, 'Other']);
    });
  } finally {
    await session.close();
  }
  expect(await productionSigns(db.admin)).toStrictEqual([BUSINESS]);
}

/**
 * The real driver and server, with one tag statement made to fail after the
 * tag was sent, so the error is the one the driver really gives.
 */
async function failureCarriesNoTag(db: FreshDatabase, failing: string): Promise<void> {
  const session = connectAsAdmin(ownerUrl(db.name), { source: 'migration' });
  const sent: unknown[] = [];
  const failOn =
    (execute: AdminConnection['execute']): AdminConnection['execute'] =>
    async (text, parameters) => {
      if (!text.includes(failing)) return await execute(text, parameters);
      sent.push(...(parameters ?? []));
      return await execute(`${text}, 1 / 0`, parameters);
    };
  const failingSession: AdminConnection = {
    ...session,
    execute: failOn(session.execute),
    transaction: async (run, options) =>
      await session.transaction(async (execute) => await run(failOn(execute)), options),
  };
  let caught: unknown;
  try {
    const vouched = await vouchForMigrations(failingSession);
    await vouched.transaction(async () => {});
  } catch (error) {
    caught = error;
  } finally {
    await session.close();
  }
  expect(caught, failing).toBeInstanceOf(Error);
  expect(sent, failing).toHaveLength(1);
  // A yes or no, so a failure here never prints the tag either.
  const printed = inspect(caught, { depth: null, showHidden: true });
  expect(printed.includes(String(sent[0])), `${failing}: the error carries the tag`).toBe(false);
}
