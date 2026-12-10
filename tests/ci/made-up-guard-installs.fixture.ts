// SPDX-License-Identifier: AGPL-3.0-only
// Real owner connections and rolled-back writes for the installer schedules.
import { randomUUID } from 'node:crypto';
import { expect } from 'vitest';
import { ADMITTED } from '../../scripts/ops/made-up-install.ts';
import { serverUrl } from './staging-no-production-data.fixture.ts';
import {
  guardMadeUp,
  markMadeUp,
  productionSigns,
  type OwnerQuery,
} from '../../scripts/ops/made-up-only.ts';
import {
  connectAsAdmin,
  type AdminConnection,
} from '../../packages/core-records/src/tenancy/database.ts';
import { createEmptyDatabase } from '../support/fresh-database.ts';

export const LIST: readonly string[] = ['ada@alpha.local'];
export const FOREIGN_SIGN: string = 'it holds a sign-in that is not a made-up address';

/** Ask the installed guard about a real write, then roll back the probe and its ledger note. */
export function restricted(admin: AdminConnection): Promise<boolean> {
  return admin.transaction(async (execute) => {
    await execute('savepoint guard_probe');
    try {
      await execute('insert into auth.users (id, email) values ($1, $2)', [
        randomUUID(),
        `foreign-${randomUUID()}@company.local`,
      ]);
      return (await productionSigns({ execute })).includes(FOREIGN_SIGN);
    } finally {
      await execute('rollback to savepoint guard_probe');
    }
  });
}

/** An owner connection that runs `between(n)` after its nth statement. */
export function stepping(admin: OwnerQuery, between: (n: number) => Promise<void>): OwnerQuery {
  let n = 0;
  return {
    async execute<Row>(sql: string, parameters?: readonly unknown[]) {
      const rows = await admin.execute<Row>(sql, parameters);
      n += 1;
      await between(n);
      return rows;
    },
  };
}

export async function withAuthDatabase(
  part: string,
  body: (admin: AdminConnection, other: AdminConnection) => Promise<void>,
  marked = false,
): Promise<void> {
  const db = await createEmptyDatabase({ part });
  const url = new URL(serverUrl!);
  url.pathname = `/${db.name}`;
  const other = connectAsAdmin(url.toString(), { source: 'harness' });
  try {
    await db.admin.execute('create schema auth');
    await db.admin.execute('create table auth.users (id uuid primary key, email text)');
    if (marked) await markMadeUp(db.admin, []);
    await body(db.admin, other);
  } finally {
    await other.close();
    await db.drop();
  }
}

export async function interruptReplacement(admin: AdminConnection): Promise<void> {
  await admin.execute(`create function ops_astro_made_up.interrupt_list() returns trigger
    language plpgsql as $$ begin raise exception 'list replacement interrupted'; end $$`);
  await admin.execute(`create trigger interrupt_list before delete on ${ADMITTED}
    for each row execute function ops_astro_made_up.interrupt_list()`);
  try {
    await expect(guardMadeUp(admin, ['mia@alpha.local'])).rejects.toThrow(
      'list replacement interrupted',
    );
  } finally {
    await admin.execute(`drop trigger interrupt_list on ${ADMITTED}`);
  }
}
