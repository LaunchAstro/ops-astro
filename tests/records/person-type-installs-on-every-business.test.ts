// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: #2644: the domain model's contact link attributes, retired identifiers and the person record type, held by the schema and its migration
//
// #2644: the `person` record type (CS-7.10, register 37). A person is a record
// of its own type sharing the `people` row's id; the type carries the person
// card's configurable lines (job title, how to reach them, photo) while the
// name stays on the `people` row and email and phone stay observed
// identifiers. It is installed the way `team_conversation` was: the migration
// writes it for every business installed before it, and `installTaskSpine`
// writes it for a new business and brings an older one forward.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  applyMigrations,
  readMigrations,
} from '../../packages/core-records/src/tenancy/migrate.ts';
import { installTaskSpine } from '../../packages/core-records/src/tasks/install.ts';
import {
  createEmptyDatabase,
  createFreshDatabase,
  databaseUrlFromEnvironment,
  type EmptyDatabase,
  type FreshDatabase,
} from '../support/fresh-database.ts';
import { insertBusiness } from '../identity/fixture.ts';
import type { Database, TenantQuery } from '../../packages/core-records/src/tenancy/database.ts';

const serverUrl = databaseUrlFromEnvironment();

if (serverUrl === undefined) {
  console.warn('person type: DATABASE_URL is unset, so nothing below ran and nothing is proved.');
}

const ALL = readMigrations('migrations');
const MINE = ALL.filter((m) => m.version.endsWith('_contact_links'));
const BEFORE = ALL.filter((m) => MINE.length > 0 && m.version < (MINE[0]?.version ?? ''));
const AFTER = ALL.filter((m) => MINE.length > 0 && m.version > (MINE[0]?.version ?? ''));

interface FieldRow {
  readonly key: string;
  readonly label: string;
  readonly value_type: string;
  readonly slot: string | null;
  readonly write_mode: string;
  readonly visibility_class: string;
  readonly origin: string;
}

async function personFields(database: Database, businessId: string): Promise<readonly FieldRow[]> {
  return await database.withBusiness(
    businessId,
    async (tx: TenantQuery) =>
      await tx.query<FieldRow>(
        `select f.key, f.label, f.value_type, f.slot, f.write_mode, f.visibility_class, f.origin
           from field_defs f
           join record_types t on t.business_id = f.business_id and t.id = f.record_type_id
          where t.business_id = $1 and t.key = 'person'
          order by f.key`,
        [tx.businessId],
      ),
  );
}

const field = (key: string, label: string): FieldRow => ({
  key,
  label,
  value_type: 'text',
  slot: null,
  write_mode: 'generic',
  visibility_class: 'internal',
  origin: 'core',
});

const EXPECTED: readonly FieldRow[] = [
  field('how_to_reach', 'How to reach them'),
  field('job_title', 'Job title'),
  field('photo', 'Photo'),
];

async function personTypeCount(database: Database, businessId: string): Promise<unknown> {
  return await database.withBusiness(
    businessId,
    async (tx) =>
      await tx.query(
        `select count(*)::int as n from record_types where business_id = $1 and key = 'person'`,
        [tx.businessId],
      ),
  );
}

/** Takes the person type and its fields away, as on a business installed before either existed. */
async function removePersonType(tx: TenantQuery): Promise<void> {
  await tx.query(
    `delete from field_defs where business_id = $1 and record_type_id =
       (select id from record_types where business_id = $1 and key = 'person')`,
    [tx.businessId],
  );
  await tx.query(`delete from record_types where business_id = $1 and key = 'person'`, [
    tx.businessId,
  ]);
}

/** A business installed before the migration has it after; a business with no spine has none. */
async function migrationInstalls(db: EmptyDatabase): Promise<void> {
  expect(MINE).toHaveLength(1);
  await applyMigrations(db.admin, BEFORE);
  const installed = await insertBusiness(db.app, 'installed-before');
  const bare = await insertBusiness(db.app, 'never-installed');
  // Today's installer writes the person type too; a business installed before
  // the migration had none, so the seed takes it away again and checks.
  await db.app.withBusiness(installed, async (tx) => {
    await installTaskSpine(tx);
    await removePersonType(tx);
  });
  expect(await personTypeCount(db.app, installed)).toEqual([{ n: 0 }]);
  await applyMigrations(db.admin, [...BEFORE, ...MINE, ...AFTER]);
  expect(await personFields(db.app, installed)).toEqual(EXPECTED);
  // A business with no task spine is not an installed business: nothing is
  // written for it, as nothing was for `team_conversation`.
  expect(await personFields(db.app, bare)).toEqual([]);
  expect(await personTypeCount(db.app, installed)).toEqual([{ n: 1 }]);
}

async function newBusinessInstalls(db: FreshDatabase): Promise<void> {
  const businessId = await insertBusiness(db.app, 'new');
  await db.app.withBusiness(businessId, async (tx) => {
    await installTaskSpine(tx);
  });
  expect(await personFields(db.app, businessId)).toEqual(EXPECTED);
}

async function olderBusinessBroughtForward(db: FreshDatabase): Promise<void> {
  const businessId = await insertBusiness(db.app, 'older');
  const before = await db.app.withBusiness(businessId, async (tx) => {
    const spine = await installTaskSpine(tx);
    await removePersonType(tx);
    return spine;
  });
  const again = await db.app.withBusiness(businessId, async (tx) => await installTaskSpine(tx));
  expect(again.taskTypeId).toBe(before.taskTypeId);
  expect(again.installed).toBe(false);
  expect(await personFields(db.app, businessId)).toEqual(EXPECTED);
  expect(await personTypeCount(db.app, businessId)).toEqual([{ n: 1 }]);
}

describe.skipIf(serverUrl === undefined)('the person type: the migration', () => {
  let db: EmptyDatabase;
  beforeAll(async () => {
    db = await createEmptyDatabase({ part: 'p' });
  }, 90_000);
  afterAll(async () => {
    await db?.drop();
  });
  it('installs it once on every business installed before it', async () => {
    await migrationInstalls(db);
  });
});

describe.skipIf(serverUrl === undefined)('the person type: installTaskSpine', () => {
  let db: FreshDatabase;
  beforeAll(async () => {
    db = await createFreshDatabase({ part: 'd' });
  }, 90_000);
  afterAll(async () => {
    await db?.drop();
  });
  it('installs it on a new business', async () => {
    await newBusinessInstalls(db);
  });
  it('brings forward a business installed without it, touching nothing else', async () => {
    await olderBusinessBroughtForward(db);
  });
});
