// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: Client records migration (#2642) on an installed business: a client made before it gets its record, one made after gets it with it, and its data statements rerun change nothing.
//
// #2642: migration 20261208100000 on a business installed before it. A
// client made before the migration gets its record (sharing its id, of the
// `client` type with the preset's fields), one made after gets its record
// with it, and the migration's data statements run a second time change
// nothing.

// oxlint-disable no-await-in-loop
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CLIENT_FIELDS } from '../../packages/core-records/src/clients/client-fields.ts';
import {
  applyMigrations,
  readMigrations,
} from '../../packages/core-records/src/tenancy/migrate.ts';
import {
  createEmptyDatabase,
  databaseUrlFromEnvironment,
  type EmptyDatabase,
} from '../support/fresh-database.ts';
import { insertActor, insertBusiness, insertPerson } from '../identity/fixture.ts';

const ALL = readMigrations('migrations');
const CLIENT_RECORDS = '20261208100000';
const BEFORE = ALL.filter((m) => m.version < CLIENT_RECORDS);
const MIGRATION = ALL.find((m) => m.version.startsWith(CLIENT_RECORDS));

let db: EmptyDatabase;
let alpha: string;
let actor: string;

const addClient = async (name: string): Promise<string> =>
  await db.app.withBusiness(alpha, async (tx) => {
    const id = randomUUID();
    await tx.query(
      `insert into public.clients (business_id, id, name, created_by_actor_id)
       values ($1, $2, $3, $4)`,
      [alpha, id, name, actor],
    );
    return id;
  });

/** Every client record of alpha's and its type's fields, as one text. */
const shape = async (): Promise<string> =>
  JSON.stringify(
    await db.admin.execute(
      `select r.id::text, t.key as type, r.data,
              (select array_agg(f.key order by f.key) from public.field_defs f
                where f.business_id = t.business_id and f.record_type_id = t.id) as fields
         from public.records r
         join public.record_types t on t.business_id = r.business_id and t.id = r.record_type_id
        where r.business_id = $1 and t.key = 'client'
        order by 1`,
      [alpha],
    ),
  );

describe.skipIf(databaseUrlFromEnvironment() === undefined)(
  'the client records migration on an installed business',
  () => {
    beforeAll(async () => {
      db = await createEmptyDatabase({ part: 'clientrecords' });
      await applyMigrations(db.admin, BEFORE);
      alpha = await insertBusiness(db.app, 'alpha');
      actor = await db.app.withBusiness(alpha, async (tx) => {
        const person = await insertPerson(tx, 'Ada');
        return await insertActor(tx, person);
      });
    }, 300_000);

    afterAll(async () => {
      await db?.drop();
    });

    it('a client made before the migration gets its record, one made after gets it with it, and a rerun changes nothing', async () => {
      const earlier = await addClient('Earlier Clinic');
      await db.closeSessions();
      await applyMigrations(db.admin, ALL);
      const later = await addClient('Later Clinic');
      const rows = await db.admin.execute<{ id: string; type: string; fields: string[] }>(
        `select r.id::text as id, t.key as type,
                (select array_agg(f.key order by f.key) from public.field_defs f
                  where f.business_id = t.business_id and f.record_type_id = t.id) as fields
           from public.records r
           join public.record_types t on t.business_id = r.business_id and t.id = r.record_type_id
          where r.id = any($1::uuid[]) order by r.created_at`,
        [[earlier, later]],
      );
      const fields = CLIENT_FIELDS.map((field) => field.key).toSorted();
      expect(rows).toEqual([
        { id: earlier, type: 'client', fields },
        { id: later, type: 'client', fields },
      ]);
      const after = await shape();
      for (const statement of MIGRATION?.statements ?? []) {
        if (
          /^\s*(create|alter|grant|revoke)\b/iu.test(statement.replace(/^(--[^\n]*\n|\s)*/u, ''))
        ) {
          continue;
        }
        await db.admin.execute(statement);
      }
      expect(await shape()).toBe(after);
    }, 300_000);
  },
);
