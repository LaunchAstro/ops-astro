// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: Record shape migration on installed businesses: the client type's seventeen preset fields take the kind, place and tracked mark the preset held in code, and the upgrade drill's comparison finds no row changed in a column it had before.
//
// The record shape migration on businesses installed before it. Each has a
// client, so its client type's seventeen preset fields exist without a kind.
// After the upgrade they carry the kind, place and tracked mark the preset held
// in code, and the upgrade drill's own comparison finds no row of any table
// changed in a column it had before: the migration writes only the columns it
// adds, so it declares no change, and the rows it writes are exactly the
// client type's preset fields. Before it, today's readers still read every
// field definition, each without a kind, place or tracked mark.

// oxlint-disable no-await-in-loop
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CLIENT_FIELDS } from '../../packages/core-records/src/clients/client-fields.ts';
import { readFieldDefinitions } from '../../packages/core-records/src/records/field-store.ts';
import {
  applyMigrations,
  readMigrations,
} from '../../packages/core-records/src/tenancy/migrate.ts';
import type { AdminConnection } from '../../packages/core-records/src/tenancy/database.ts';
import {
  createEmptyDatabase,
  databaseUrlFromEnvironment,
  type EmptyDatabase,
} from '../support/fresh-database.ts';
import { insertActor, insertBusiness, insertPerson } from '../identity/fixture.ts';
// @ts-expect-error -- the drill's comparison is plain JavaScript, with no declaration file
import { compare } from '../../scripts/local/upgrade-drill-changes.mjs';

const ALL = readMigrations('migrations');
const SHAPE = ALL.find((m) => m.version.endsWith('_record_shape'));
const BEFORE = ALL.filter((m) => SHAPE !== undefined && m.version < SHAPE.version);

interface Table {
  readonly columns: readonly string[];
  readonly rows: readonly string[];
}

let db: EmptyDatabase;
let installed: Map<string, Table>;
let readBefore: readonly { kind: unknown; position: unknown; tracked: unknown }[] | Error = [];
const businesses: { id: string; key: string }[] = [];

/**
 * Every ordinary table's rows as the drill reads them: `jsonb` text, read as
 * the owner, without the columns a table gained since `before`.
 */
async function snapshot(
  admin: AdminConnection,
  before?: ReadonlyMap<string, Table>,
): Promise<Map<string, Table>> {
  const tables = await admin.execute<{ name: string; columns: string[] }>(
    `select n.nspname || '.' || c.relname as name,
            array(select a.attname::text from pg_attribute a
                   where a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped) as columns
       from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where c.relkind = 'r' and n.nspname <> 'information_schema' and n.nspname !~ '^pg_'
        and n.nspname || '.' || c.relname <> 'ops.schema_migrations'
      order by 1`,
  );
  const shot = new Map<string, Table>();
  for (const table of tables) {
    const earlier = before?.get(table.name)?.columns ?? table.columns;
    const added = table.columns.filter((column) => !earlier.includes(column));
    const [schema, relation] = table.name.split('.');
    const rows = await admin.execute<{ row: string }>(
      `select (to_jsonb(t) - $1::text[])::text as row from "${schema ?? ''}"."${relation ?? ''}" t`,
      [added],
    );
    shot.set(table.name, { columns: table.columns, rows: rows.map((r) => r.row) });
  }
  return shot;
}

const rowName = ({ business_id, key }: { business_id: string; key: string }): string =>
  `${business_id}:${key}`;

const PRESET_SHAPE = CLIENT_FIELDS.map((field, at) => ({
  key: field.key,
  kind: field.format,
  position: at + 1,
  tracked: field.history === true,
}));

/** Two businesses with a client each before the migration, then the upgrade; the rows before. */
async function installedThenUpgraded(): Promise<Map<string, Table>> {
  db = await createEmptyDatabase({ part: 'shapeupgrade' });
  await applyMigrations(db.admin, BEFORE);
  for (const [key, client] of [
    ['upgrade-alpha', 'Saltbush Joinery'],
    ['upgrade-bravo', 'Harbour Lane Bakery'],
  ] as const) {
    const id = await insertBusiness(db.app, key);
    await db.app.withBusiness(id, async (tx) => {
      const actor = await insertActor(tx, await insertPerson(tx, `${key} owner`));
      await tx.query(
        `insert into public.clients (business_id, id, name, created_by_actor_id)
         values ($1, $2, $3, $4)`,
        [id, randomUUID(), client, actor],
      );
    });
    businesses.push({ id, key });
  }
  const [first] = businesses;
  readBefore = await db.app
    .withBusiness(first?.id ?? '', async (tx) => {
      const [type] = await tx.query<{ id: string }>(
        `select id from public.record_types where business_id = $1 and key = 'client'`,
        [first?.id ?? ''],
      );
      const fields = await readFieldDefinitions(tx, type?.id ?? '');
      return fields.map(({ kind, position, tracked }) => ({ kind, position, tracked }));
    })
    .catch((error: unknown) => (error instanceof Error ? error : new Error(String(error))));
  await db.closeSessions();
  const shot = await snapshot(db.admin);
  await applyMigrations(db.admin, ALL);
  return shot;
}

async function presetShapeAfterUpgrade(): Promise<void> {
  expect(SHAPE).toBeDefined();
  for (const { id } of businesses) {
    const fields = await db.app.withBusiness(id, async (tx) => {
      const [type] = await tx.query<{ id: string }>(
        `select id from public.record_types where business_id = $1 and key = 'client'`,
        [id],
      );
      return await readFieldDefinitions(tx, type?.id ?? '');
    });
    const shape = fields
      .map(({ key, kind, position, tracked }) => ({ key, kind, position, tracked }))
      .toSorted((a, b) => (a.position ?? 0) - (b.position ?? 0));
    expect(shape).toStrictEqual(PRESET_SHAPE);
  }
}

async function drillSeesOnlyAddedColumns(): Promise<void> {
  // No row of any table changed in a column it had before, so the drill
  // excuses nothing and the migration needs no `.changes.json`.
  const after = await snapshot(db.admin, installed);
  expect(compare(installed, after, [])).toStrictEqual([]);
  // The rows the migration did write, in the columns it added: the client
  // type's preset fields of each business, and no other field.
  const written = await db.admin.execute<{ business_id: string; key: string }>(
    `select f.business_id, f.key from public.field_defs f
      where f.kind is not null or f.position is not null or f.tracked`,
  );
  const expected = businesses.flatMap(({ id }) =>
    CLIENT_FIELDS.map((field) => ({ business_id: id, key: field.key })),
  );
  expect(written.map((row) => rowName(row)).toSorted()).toStrictEqual(
    expected.map((row) => rowName(row)).toSorted(),
  );
  const clientTypes = await db.admin.execute<{ n: number }>(
    `select count(*)::int as n from public.record_types where key = 'client'`,
  );
  expect(clientTypes.map((row) => row.n)).toStrictEqual([businesses.length]);
}

describe.skipIf(databaseUrlFromEnvironment() === undefined)(
  'the record shape migration on installed businesses',
  () => {
    beforeAll(async () => {
      installed = await installedThenUpgraded();
    }, 300_000);

    afterAll(async () => {
      await db?.drop();
    });

    it('field definitions read before the shape migration have no kind, position or tracked mark', () => {
      if (readBefore instanceof Error) throw readBefore;
      expect(readBefore).toHaveLength(CLIENT_FIELDS.length);
      expect(new Set(readBefore.map((field) => JSON.stringify(field)))).toStrictEqual(
        new Set([JSON.stringify({ kind: null, position: null, tracked: false })]),
      );
    });
    it(
      "field definitions carry kind, position and tracked, and the client type's seventeen fields match the preset after the migration",
      presetShapeAfterUpgrade,
    );
    it(
      'the upgrade drill sees exactly the field definition rows the shape migration declares',
      drillSeesOnlyAddedColumns,
    );
  },
);
