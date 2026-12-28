// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: losing installed sign-in provenance metadata cannot clear an owner-written sign-in
//
// Provenance metadata is part of the installed guard. Losing it cannot turn
// an owner-written sign-in into one the seed created.
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { ADMITTED, UNVOUCHED } from '../../scripts/ops/made-up-install.ts';
import { admitBeforeSignIns, productionSigns } from '../../scripts/ops/made-up-only.ts';
import { createEmptyDatabase } from '../support/fresh-database.ts';
import { serverUrl } from './staging-no-production-data.fixture.ts';

describe.skipIf(serverUrl === undefined)('missing local sign-in provenance', () => {
  it.each([{ tables: [ADMITTED] }, { tables: [UNVOUCHED] }, { tables: [ADMITTED, UNVOUCHED] }])(
    'losing metadata $tables cannot clear an unvouched sign-in',
    async ({ tables }) => {
      const db = await createEmptyDatabase({ part: 'missingprovenance' });
      try {
        await db.admin.execute('create schema auth');
        await db.admin.execute('create table auth.users (id uuid primary key, email text)');
        expect(await admitBeforeSignIns(db.admin, true, ['ada@alpha.local'])).toEqual([]);
        await db.admin.execute('insert into auth.users (id, email) values ($1, $2)', [
          randomUUID(),
          'ada@alpha.local',
        ]);
        expect(await productionSigns(db.admin)).not.toEqual([]);
        // Names come from the installer's constants, never caller input.
        for (const table of tables) {
          // oxlint-disable-next-line no-await-in-loop
          await db.admin.execute(`drop table ${table}`);
        }
        expect(await productionSigns(db.admin)).toContain('a table has no made-up guard');
      } finally {
        await db.drop();
      }
    },
  );
});
