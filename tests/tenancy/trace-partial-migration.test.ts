// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: The forward receipt migration executes as a non-superuser owner and preserves existing multi-event gap rows.

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createEmptyDatabase, type EmptyDatabase } from '../support/fresh-database.ts';
import { readMigrations } from '../../packages/core-records/src/tenancy/migrate.ts';

const noDatabase = process.env['DATABASE_URL'] === undefined;
let db: EmptyDatabase;
beforeAll(async () => {
  if (!noDatabase) db = await createEmptyDatabase({ part: 'trace_partial_migration' });
});
afterAll(async () => {
  await db?.drop();
});

it.skipIf(noDatabase)(
  'Trace receipts migration: a non-superuser owner preserves old gap rows and installs terminal constraints',
  async () => {
    const migration = readMigrations('migrations').find((entry) =>
      entry.version.endsWith('_trace_partial_receipts'),
    );
    expect(migration, 'a forward terminal-receipt migration exists').toBeDefined();
    const id = randomUUID();
    const business = randomUUID();
    await expect(
      db.admin.transaction(async (execute) => {
        await execute(`grant create on schema public to "${db.restrictedRole}"`);
        await execute(`set local role "${db.restrictedRole}"`);
        expect(await execute('select rolsuper from pg_roles where rolname = current_user')).toEqual(
          [{ rolsuper: false }],
        );
        await execute(`create table public.trace_export_gaps (
      business_id uuid not null, id uuid primary key, code text not null,
      from_tx xid8, from_id uuid, events integer not null check (events > 0),
      constraint trace_export_gaps_code_known check (code in ('target_timeout', 'target_refused')))`);
        await execute(
          `insert into public.trace_export_gaps values ($1, $2, 'target_timeout', null, null, 20)`,
          [business, id],
        );
        for (const statement of migration?.statements ?? []) {
          // eslint-disable-next-line no-await-in-loop -- exercise the migration in its installed order
          await execute(statement);
        }
        expect(
          await execute(
            'select code, events, from_tx, from_id from public.trace_export_gaps where id = $1',
            [id],
          ),
        ).toEqual([{ code: 'target_timeout', events: 20, from_tx: null, from_id: null }]);
        expect(
          await execute(
            `insert into public.trace_export_gaps values ($1, $2, 'target_partial_warning', '123'::xid8, $3, 1) returning events`,
            [business, randomUUID(), randomUUID()],
          ),
        ).toEqual([{ events: 1 }]);
        throw new Error('migration proof rolled back');
      }),
    ).rejects.toThrow('migration proof rolled back');
  },
);
