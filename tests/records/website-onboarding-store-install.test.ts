// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: The agency preset's website_onboarding type: the migration installs it on every business that keeps clients and on no other, the same as installWebsiteType gives a business made after it; installs at once make one; an earlier submission reads as brand voice.
/* eslint-disable max-lines-per-function -- one suite on one world, its cases in order */
//
// The `agency` preset's `website_onboarding` record type: one field per question code of the
// website form's release plus the questionnaire version, every one owned by
// `questionnaire.answer`. The migration writes it for every business that keeps clients and for
// no other; a business made after it gets the type with its first website answer, through
// `installWebsiteType`. Both paths give a new and an installed business the same type and the
// same fields, a second install changes nothing, and the migration's generated rows are the
// definition's. The same migration gives each submission its form, and a submission written
// before it reads as a brand voice one.

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  applyMigrations,
  readMigrations,
} from '../../packages/core-records/src/tenancy/migrate.ts';
import { installTaskSpine } from '../../packages/core-records/src/tasks/install.ts';
import {
  installWebsiteType,
  websiteFields,
} from '../../packages/core-records/src/voice/website-store.ts';
import { WEBSITE_V1 } from '../../packages/core-records/src/voice/index.ts';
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
  console.warn('website onboarding type: DATABASE_URL is unset, so nothing below ran.');
}

const ALL = readMigrations('migrations');
const MINE = ALL.filter((m) => m.version.endsWith('_website_onboarding_record'));
const BEFORE = ALL.filter((m) => MINE.length > 0 && m.version < (MINE[0]?.version ?? ''));
const AFTER = ALL.filter((m) => MINE.length > 0 && m.version > (MINE[0]?.version ?? ''));

/** The type and its fields as stored, ids left out, so two businesses compare. */
async function voiceType(database: Database, businessId: string): Promise<unknown> {
  return await database.withBusiness(businessId, async (tx) => ({
    types: await tx.query(
      `select key, name, origin, retention_class from record_types
        where business_id = $1 and key = 'website_onboarding'`,
      [tx.businessId],
    ),
    fields: await tx.query(
      `select f.key, f.label, f.value_type, f.slot, f.write_mode, f.owning_operation,
              f.escalating_operation, f.visibility_class, f.searchable, f.unique_value, f.origin
         from field_defs f
         join record_types t on t.business_id = f.business_id and t.id = f.record_type_id
        where t.business_id = $1 and t.key = 'website_onboarding'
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
  types: [
    {
      key: 'website_onboarding',
      name: 'Website onboarding',
      origin: 'preset',
      retention_class: 'work',
    },
  ],
  fields: websiteFields()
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

/** One brand voice submission of the business's client, written as the submit store wrote it. */
async function submittedBefore(database: Database, businessId: string): Promise<string> {
  return await database.withBusiness(businessId, async (tx) => {
    const [row] = await tx.query<{ readonly id: string }>(
      `insert into public.questionnaire_submissions
         (business_id, client_id, version, answers, record_revision, submitted_by_actor_id,
          operation_id)
       select c.business_id, c.id, 'voice-2026-10-22-v5', '{}'::jsonb, 1, c.created_by_actor_id,
              'made-up-operation'
         from public.clients c where c.business_id = $1 limit 1
       returning id::text as id`,
      [tx.businessId],
    );
    return String(row?.id);
  });
}

const install = async (database: Database, businessId: string): Promise<void> => {
  await database.withBusiness(businessId, async (tx) => {
    await installWebsiteType(tx);
  });
};

describe.skipIf(serverUrl === undefined)('the website onboarding type: the migration', () => {
  let db: EmptyDatabase;
  beforeAll(async () => {
    db = await createEmptyDatabase({ part: 'wv' });
  }, 90_000);
  afterAll(async () => {
    await db?.drop();
  });

  it('installs the type on every business that keeps clients, the same as the install function, and on no other', async () => {
    expect(MINE).toHaveLength(1);
    expect(EXPECTED.fields).toHaveLength(WEBSITE_V1.questions.length + 1);
    await applyMigrations(db.admin, BEFORE);
    const installed = await keepsClients(db.app, 'installed-before');
    const earlier = await submittedBefore(db.app, installed);
    const tasksOnly = await insertBusiness(db.app, 'tasks-only');
    await db.app.withBusiness(tasksOnly, async (tx) => {
      await installTaskSpine(tx);
    });
    await db.closeSessions();
    await applyMigrations(db.admin, [...BEFORE, ...MINE, ...AFTER]);
    expect(await voiceType(db.app, installed)).toEqual(EXPECTED);
    expect(await voiceType(db.app, tasksOnly)).toEqual(NONE);
    // A submission written before the migration is a brand voice one.
    const [form] = await db.admin.execute<{ readonly form: string }>(
      'select form from public.questionnaire_submissions where id = $1',
      [earlier],
    );
    expect(form?.form).toBe('brand_voice');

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

describe.skipIf(serverUrl === undefined)(
  'the website onboarding type: on a business without it',
  () => {
    let db: FreshDatabase;
    beforeAll(async () => {
      db = await createFreshDatabase({ part: 'ww' });
    }, 90_000);
    afterAll(async () => {
      await db?.drop();
    });

    it('installs once however many installs run at once', async () => {
      const businessId = await keepsClients(db.app, 'installs-at-once');
      await Promise.all([1, 2, 3].map(async () => await install(db.app, businessId)));
      expect(await voiceType(db.app, businessId)).toEqual(EXPECTED);
    });
  },
);

const MIGRATION_FILE = resolve(
  import.meta.dirname,
  '../../migrations',
  `${MINE[0]?.version ?? 'missing_website_onboarding_record'}.sql`,
);

/** Every `('key', 'label')` row of the migration's values list, quotes undone. */
function migrationRows(): readonly { readonly key: string; readonly label: string }[] {
  const sql = readFileSync(MIGRATION_FILE, 'utf8');
  const list = sql.slice(sql.indexOf('cross join (values'), sql.indexOf(') as f (key, label)'));
  const row = /\(\s*'((?:[^']|'')*)'\s*,\s*'((?:[^']|'')*)'\s*\)/gu;
  return [...list.matchAll(row)].map((match) => ({
    key: (match[1] ?? '').replaceAll("''", "'"),
    label: (match[2] ?? '').replaceAll("''", "'"),
  }));
}

describe("the website onboarding migration's generated field rows", () => {
  it('are the questionnaire version and every website question code with its prompt, in order, and nothing else', () => {
    expect(MINE).toHaveLength(1);
    const rows = migrationRows();
    expect(rows).toHaveLength(WEBSITE_V1.questions.length + 1);
    expect(rows).toStrictEqual(websiteFields(WEBSITE_V1));
  });
});
