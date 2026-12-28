// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: #2715: the agency preset's brand_voice type: the migration installs it on every business that keeps clients and on no other, with the same type and fields installBrandVoiceType gives a business made after it; installs at once make one.
/* eslint-disable max-lines-per-function -- one suite on one world, its cases in order */
//
// The `agency` preset's `brand_voice` record type (#2715, spec #2712): one field per v5
// question code plus the questionnaire version, every one owned by `questionnaire.answer`.
// The migration writes it for every business that keeps clients and for no other; a business
// made after it gets the type with its first answer, through `installBrandVoiceType`. Both
// paths give a new and an installed business the same type and the same fields, and a second
// install changes nothing.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  applyMigrations,
  readMigrations,
} from '../../packages/core-records/src/tenancy/migrate.ts';
import { installTaskSpine } from '../../packages/core-records/src/tasks/install.ts';
import {
  brandVoiceFields,
  installBrandVoiceType,
} from '../../packages/core-records/src/voice/answers-store.ts';
import { VOICE_V5 } from '../../packages/core-records/src/voice/index.ts';
import {
  createEmptyDatabase,
  createFreshDatabase,
  databaseUrlFromEnvironment,
  type EmptyDatabase,
  type FreshDatabase,
} from '../support/fresh-database.ts';
import { insertActor, insertBusiness, insertPerson } from '../identity/fixture.ts';
import type { Database } from '../../packages/core-records/src/tenancy/database.ts';

const serverUrl = databaseUrlFromEnvironment();

if (serverUrl === undefined) {
  console.warn('brand voice type: DATABASE_URL is unset, so nothing below ran.');
}

const ALL = readMigrations('migrations');
const MINE = ALL.filter((m) => m.version.endsWith('_brand_voice_record'));
const BEFORE = ALL.filter((m) => MINE.length > 0 && m.version < (MINE[0]?.version ?? ''));
const AFTER = ALL.filter((m) => MINE.length > 0 && m.version > (MINE[0]?.version ?? ''));

/** The type and its fields as stored, ids left out, so two businesses compare. */
async function voiceType(database: Database, businessId: string): Promise<unknown> {
  return await database.withBusiness(businessId, async (tx) => ({
    types: await tx.query(
      `select key, name, origin, retention_class from record_types
        where business_id = $1 and key = 'brand_voice'`,
      [tx.businessId],
    ),
    fields: await tx.query(
      `select f.key, f.label, f.value_type, f.slot, f.write_mode, f.owning_operation,
              f.escalating_operation, f.visibility_class, f.searchable, f.unique_value, f.origin
         from field_defs f
         join record_types t on t.business_id = f.business_id and t.id = f.record_type_id
        where t.business_id = $1 and t.key = 'brand_voice'
        order by f.key`,
      [tx.businessId],
    ),
  }));
}

const field = (key: string, label: string) => ({
  key,
  label,
  value_type: key === 'questionnaire_version' ? 'text' : 'json',
  slot: null,
  write_mode: 'operation',
  owning_operation: ['questionnaire.answer'],
  escalating_operation: null,
  visibility_class: 'internal',
  searchable: false,
  unique_value: false,
  origin: 'preset',
});

const EXPECTED = {
  types: [{ key: 'brand_voice', name: 'Brand voice', origin: 'preset', retention_class: 'work' }],
  fields: brandVoiceFields()
    .map((one) => field(one.key, one.label))
    .toSorted((x, y) => (x.key < y.key ? -1 : 1)),
};
const NONE = { types: [], fields: [] };

/** A business with its task spine and one client, so the client type too. */
async function keepsClients(database: Database, key: string): Promise<string> {
  const businessId = await insertBusiness(database, key);
  await database.withBusiness(businessId, async (tx) => {
    await installTaskSpine(tx);
    const actor = await insertActor(tx, await insertPerson(tx, 'Ada'));
    await tx.query(
      `insert into public.clients (business_id, id, name, created_by_actor_id)
       values ($1, gen_random_uuid(), 'Made-up Studio', $2)`,
      [businessId, actor],
    );
  });
  return businessId;
}

const install = async (database: Database, businessId: string): Promise<void> => {
  await database.withBusiness(businessId, async (tx) => {
    await installBrandVoiceType(tx);
  });
};

describe.skipIf(serverUrl === undefined)('the brand voice type: the migration', () => {
  let db: EmptyDatabase;
  beforeAll(async () => {
    db = await createEmptyDatabase({ part: 'bv' });
  }, 90_000);
  afterAll(async () => {
    await db?.drop();
  });

  it('installs the type on every business that keeps clients, the same as the install function, and on no other', async () => {
    expect(MINE).toHaveLength(1);
    expect(EXPECTED.fields).toHaveLength(VOICE_V5.questions.length + 1);
    await applyMigrations(db.admin, BEFORE);
    const installed = await keepsClients(db.app, 'installed-before');
    const tasksOnly = await insertBusiness(db.app, 'tasks-only');
    await db.app.withBusiness(tasksOnly, async (tx) => {
      await installTaskSpine(tx);
    });
    await db.closeSessions();
    await applyMigrations(db.admin, [...BEFORE, ...MINE, ...AFTER]);
    expect(await voiceType(db.app, installed)).toEqual(EXPECTED);
    expect(await voiceType(db.app, tasksOnly)).toEqual(NONE);

    // A new business after the migration: the install function writes the same rows.
    const made = await keepsClients(db.app, 'made-after');
    expect(await voiceType(db.app, made)).toEqual(NONE);
    await install(db.app, made);
    expect(await voiceType(db.app, made)).toEqual(await voiceType(db.app, installed));
    // The install function on a business the migration installed changes nothing.
    await install(db.app, installed);
    expect(await voiceType(db.app, installed)).toEqual(EXPECTED);
  });
});

describe.skipIf(serverUrl === undefined)('the brand voice type: on a business without it', () => {
  let db: FreshDatabase;
  beforeAll(async () => {
    db = await createFreshDatabase({ part: 'bw' });
  }, 90_000);
  afterAll(async () => {
    await db?.drop();
  });

  it('installs once however many installs run at once', async () => {
    const businessId = await keepsClients(db.app, 'installs-at-once');
    await Promise.all([1, 2, 3].map(async () => await install(db.app, businessId)));
    expect(await voiceType(db.app, businessId)).toEqual(EXPECTED);
  });
});
