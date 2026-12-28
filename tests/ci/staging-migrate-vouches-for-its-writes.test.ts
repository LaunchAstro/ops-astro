// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite conformance: Staging's migrate window: on a marked made-up database the real migrate command applies a backfill of a tenant table and staging's preflight passes, while an owner write after it, one on the run's session outside its transactions and one on another session still refuse; the tag never shows in an error, and a database the guard never stood on gets nothing of the guard's.
// S0-1a, staging's migrate window: on a marked made-up database the migrate
// run vouches for its own writes, so a reviewed migration that backfills a
// tenant table leaves staging's preflight passing. The run is the repository's
// migrate command, with one made-up backfill pending beside every real
// migration already applied. The guard still notes every
// other owner write: one after the run, one on the run's session outside its
// transactions, and one on another session that sets the tag's settings by
// hand. The tag never shows in an error, and a database the guard never stood
// on (production) gets nothing of the guard's.

import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inspect } from 'node:util';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createFreshDatabase, type FreshDatabase } from '../support/fresh-database.ts';
import {
  connectAsAdmin,
  type AdminConnection,
} from '../../packages/core-records/src/tenancy/database.ts';
import { vouchForMigrations } from '../../scripts/ops/made-up-migrate.ts';
import { madeUpSeedSigns, markMadeUp, productionSigns } from '../../scripts/ops/made-up-only.ts';
import { stagingSigns } from '../../scripts/ops/deploy.ts';
import { businessRow, serverUrl } from './staging-no-production-data.fixture.ts';

const REPO = new URL('../../', import.meta.url).pathname;
const MIGRATE = join(REPO, 'scripts/db-migrate.mjs');
/**
 * A made-up backfill, the shape of 20261018050000_single_operator_launch: one
 * setting for every business that has settings. It sorts after every real
 * migration, so on a database that holds them all it is the only one pending.
 */
const BACKFILL = '20991231235959_made_up_backfill';
const BACKFILL_SQL = `insert into public.business_settings
  (business_id, id, key, label, value_type, value, write_mode, owning_operation,
   visibility_class, origin)
select s.business_id, gen_random_uuid(), 'made_up_backfill', 'Made-up backfill',
       'boolean', 'false'::jsonb, 'operation', array['settings.set_made_up_backfill'],
       'internal', 'core'
  from (select distinct business_id from public.business_settings) s
on conflict do nothing;
`;
const RECORD = 'it holds a record the seed cannot vouch for';
const BUSINESS = 'it holds a business the seed did not make';

/** The owner's URL for one throwaway database on the test server. */
function ownerUrl(name: string): string {
  const url = new URL(serverUrl ?? '');
  url.pathname = `/${name}`;
  return url.toString();
}

/** The real migrate command, as a staging migrate window runs it. */
function migrateCommand(url: string, script = MIGRATE): { status: number | null; out: string } {
  const result = spawnSync(process.execPath, [script], {
    encoding: 'utf8',
    env: { ...process.env, DATABASE_ADMIN_URL: url },
  });
  return { status: result.status, out: `${result.stdout}${result.stderr}` };
}

/**
 * A copy of the repository's migrate command whose migrations are the real
 * ones plus BACKFILL. The command reads the migrations beside its own folder,
 * so its three files are copied byte for byte and the code they import is the
 * repository's own, linked. Run against a database that holds every real
 * migration, it applies BACKFILL alone, so nothing it does reaches roles the
 * whole server shares, which other files change while they run.
 */
function migrateCommandWithBackfill(): { root: string; script: string } {
  const root = mkdtempSync(join(tmpdir(), 'staging-migrate-'));
  mkdirSync(join(root, 'scripts/ops'), { recursive: true });
  copyFileSync(MIGRATE, join(root, 'scripts/db-migrate.mjs'));
  for (const file of ['scripts/ops/made-up-migrate.ts', 'scripts/ops/made-up-install.ts'])
    copyFileSync(join(REPO, file), join(root, file));
  symlinkSync(join(REPO, 'packages'), join(root, 'packages'));
  mkdirSync(join(root, 'migrations'));
  for (const name of readdirSync(join(REPO, 'migrations')))
    copyFileSync(join(REPO, 'migrations', name), join(root, 'migrations', name));
  writeFileSync(join(root, 'migrations', `${BACKFILL}.sql`), BACKFILL_SQL);
  return { root, script: join(root, 'scripts/db-migrate.mjs') };
}

/** Staging's own preflight, on one database. */
async function stagingSignsOn(name: string): Promise<string[]> {
  vi.stubEnv('DATABASE_ADMIN_URL', ownerUrl(name));
  return await stagingSigns();
}

/** Staging before the backfill: a made-up business that has a setting, then marked. */
async function stagingBeforeTheBackfill(): Promise<{ db: FreshDatabase; businessId: string }> {
  const db = await createFreshDatabase({ part: 's01m' });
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
  let staging: { db: FreshDatabase; businessId: string };
  let command: { root: string; script: string };

  beforeAll(async () => {
    command = migrateCommandWithBackfill();
    staging = await stagingBeforeTheBackfill();
  }, 120_000);
  afterEach(() => {
    vi.unstubAllEnvs();
  });
  afterAll(async () => {
    await staging?.db.drop();
    if (command !== undefined) rmSync(command.root, { recursive: true, force: true });
  });

  it('a migration that backfills a tenant table on a marked database applies, and staging then passes its preflight', async () => {
    const { db, businessId } = staging;
    await db.closeSessions();
    const result = migrateCommand(ownerUrl(db.name), command.script);
    expect(result.status, result.out).toBe(0);
    expect(result.out).toContain(`db-migrate: ${BACKFILL} applied`);
    expect(result.out).toMatch(/db-migrate: 1 applied, /u);
    const [row] = await db.admin.execute<{ n: number }>(
      `select count(*)::int as n from public.business_settings
        where business_id = $1 and key = 'made_up_backfill'`,
      [businessId],
    );
    expect(row?.n).toBe(1);
    expect(await stagingSignsOn(db.name)).toStrictEqual([]);
  });

  it('an owner write after the migrate run is still a record the seed cannot vouch for', async () => {
    const { db, businessId } = staging;
    await db.admin.execute(
      `update public.business_settings set label = 'Changed by hand'
        where business_id = $1 and key = 'made_up_backfill'`,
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
