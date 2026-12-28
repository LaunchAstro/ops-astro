// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: #2646: the agency preset's service record type: the migration writes it for businesses that keep clients, the first service made installs it elsewhere, and the task installer never does
//
// #2646: the `agency` preset's `service` record type (CS-7.7, R-CRM-4 finding
// 3). A client's services are links from its record to records of this type,
// so "clients with service X" is one hop. The type carries a display name and
// nothing else, in `data` with no slot (R-CRM-4 census: "Tag and service
// types: display name only, 0 slots").
//
// It is the preset's, as the client type is (origin `preset`), so it comes
// with the work that needs it, never with the task spine: a business that
// keeps no clients has no service type. The migration writes it for every
// business that has the client type; any other business gets it with the
// first service it makes, once, however many are made at once.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  applyMigrations,
  readMigrations,
} from '../../packages/core-records/src/tenancy/migrate.ts';
import { installTaskSpine } from '../../packages/core-records/src/tasks/install.ts';
import { createService } from '../../packages/core-records/src/services/services.ts';
import {
  createEmptyDatabase,
  createFreshDatabase,
  databaseUrlFromEnvironment,
  type EmptyDatabase,
  type FreshDatabase,
} from '../support/fresh-database.ts';
import { insertActor, insertBusiness, insertPerson } from '../identity/fixture.ts';
import type { Database, TenantQuery } from '../../packages/core-records/src/tenancy/database.ts';

const serverUrl = databaseUrlFromEnvironment();

if (serverUrl === undefined) {
  console.warn('service type: DATABASE_URL is unset, so nothing below ran and nothing is proved.');
}

const ALL = readMigrations('migrations');
const MINE = ALL.filter((m) => m.version.endsWith('_service_type'));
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

async function serviceFields(database: Database, businessId: string): Promise<readonly FieldRow[]> {
  return await database.withBusiness(
    businessId,
    async (tx: TenantQuery) =>
      await tx.query<FieldRow>(
        `select f.key, f.label, f.value_type, f.slot, f.write_mode, f.visibility_class, f.origin
           from field_defs f
           join record_types t on t.business_id = f.business_id and t.id = f.record_type_id
          where t.business_id = $1 and t.key = 'service'
          order by f.key`,
        [tx.businessId],
      ),
  );
}

const EXPECTED: readonly FieldRow[] = [
  {
    key: 'name',
    label: 'Name',
    value_type: 'text',
    slot: null,
    write_mode: 'generic',
    visibility_class: 'internal',
    origin: 'preset',
  },
];

const ONE_TYPE = [{ n: 1, name: 'Service', origin: 'preset' }];
const NO_TYPE = [{ n: 0, name: null, origin: null }];

async function serviceTypeCount(database: Database, businessId: string): Promise<unknown> {
  return await database.withBusiness(
    businessId,
    async (tx) =>
      await tx.query(
        `select count(*)::int as n, min(name) as name, min(origin) as origin
           from record_types where business_id = $1 and key = 'service'`,
        [tx.businessId],
      ),
  );
}

/** A business with its task spine and one client, so the client type too. */
async function keepsClients(database: Database, key: string): Promise<string> {
  const businessId = await insertBusiness(database, key);
  await database.withBusiness(businessId, async (tx) => {
    await installTaskSpine(tx);
    const actor = await insertActor(tx, await insertPerson(tx, 'Ada'));
    await tx.query(
      `insert into public.clients (business_id, id, name, created_by_actor_id)
       values ($1, gen_random_uuid(), 'Made-up Clinic', $2)`,
      [businessId, actor],
    );
  });
  return businessId;
}

/** The business that keeps clients has it after the migration; no other business does. */
async function migrationInstalls(db: EmptyDatabase): Promise<void> {
  expect(MINE).toHaveLength(1);
  await applyMigrations(db.admin, BEFORE);
  const agency = await keepsClients(db.app, 'keeps-clients');
  const base = await insertBusiness(db.app, 'tasks-only');
  await db.app.withBusiness(base, async (tx) => {
    await installTaskSpine(tx);
  });
  const bare = await insertBusiness(db.app, 'never-installed');
  await db.closeSessions();
  await applyMigrations(db.admin, [...BEFORE, ...MINE, ...AFTER]);
  expect(await serviceFields(db.app, agency)).toEqual(EXPECTED);
  expect(await serviceTypeCount(db.app, agency)).toEqual(ONE_TYPE);
  for (const business of [base, bare]) {
    // oxlint-disable-next-line no-await-in-loop -- each business measured alone
    expect(await serviceTypeCount(db.app, business), business).toEqual(NO_TYPE);
  }
}

const make = async (database: Database, businessId: string, name: string): Promise<unknown> =>
  await database.withBusiness(businessId, async (tx) => {
    const made = await createService(tx, name);
    return made.ok ? 'ok' : made.refusal.code;
  });

describe.skipIf(serverUrl === undefined)('the service type: the migration', () => {
  let db: EmptyDatabase;
  beforeAll(async () => {
    db = await createEmptyDatabase({ part: 's' });
  }, 90_000);
  afterAll(async () => {
    await db?.drop();
  });
  it('installs it once, as the preset, on every business that keeps clients and on no other', async () => {
    await migrationInstalls(db);
  });
});

describe.skipIf(serverUrl === undefined)('the service type: on a business without it', () => {
  let db: FreshDatabase;
  beforeAll(async () => {
    db = await createFreshDatabase({ part: 't' });
  }, 90_000);
  afterAll(async () => {
    await db?.drop();
  });

  it('installTaskSpine writes none, on a new business or bringing an older one forward', async () => {
    const businessId = await insertBusiness(db.app, 'tasks-only');
    for (let pass = 0; pass < 2; pass += 1) {
      // oxlint-disable-next-line no-await-in-loop -- install, then install again
      await db.app.withBusiness(businessId, async (tx) => {
        await installTaskSpine(tx);
      });
      // oxlint-disable-next-line no-await-in-loop -- read after each install
      expect(await serviceTypeCount(db.app, businessId)).toEqual(NO_TYPE);
    }
  });

  it('the first service the business makes installs the type, as the preset, once', async () => {
    const businessId = await keepsClients(db.app, 'first-service');
    expect(await serviceTypeCount(db.app, businessId)).toEqual(NO_TYPE);
    expect(await make(db.app, businessId, 'Websites')).toBe('ok');
    expect(await make(db.app, businessId, 'Search ads')).toBe('ok');
    expect(await make(db.app, businessId, 'WEBSITES')).toBe('SERVICE_NAME_TAKEN');
    expect(await serviceFields(db.app, businessId)).toEqual(EXPECTED);
    expect(await serviceTypeCount(db.app, businessId)).toEqual(ONE_TYPE);
  });

  it('first services made at once install one type: two names both made, one name made once', async () => {
    const two = await keepsClients(db.app, 'two-at-once');
    expect(await Promise.all([make(db.app, two, 'Hosting'), make(db.app, two, 'Socials')])).toEqual(
      ['ok', 'ok'],
    );
    expect(await serviceTypeCount(db.app, two)).toEqual(ONE_TYPE);
    const same = await keepsClients(db.app, 'same-at-once');
    const codes = await Promise.all([make(db.app, same, 'Hosting'), make(db.app, same, 'hosting')]);
    expect(codes.toSorted()).toEqual(['SERVICE_NAME_TAKEN', 'ok']);
    expect(await serviceTypeCount(db.app, same)).toEqual(ONE_TYPE);
    expect(await serviceFields(db.app, same)).toEqual(EXPECTED);
  });
});
