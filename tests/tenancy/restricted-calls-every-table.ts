// SPDX-License-Identifier: AGPL-3.0-only
//
// I06 and M02, the watch over every table: a checksum of each table at a prefix, taken together
// before the calls and again after each kind of call, and the writes a call is meant to leave.
// Beside `restricted-calls-callers.ts`, whose per-call fingerprint says which call moved the
// table it names. Nothing here asserts.

import type { AdminConnection } from '../../packages/core-records/src/tenancy/database.ts';
import { TABLE_SUM, type CallerName } from './restricted-calls-callers.ts';
import type { CatalogueTable } from './restricted-calls-catalogue.ts';

/** A write a function call is meant to leave: this function, by this caller, on this table. */
interface MeantWrite {
  readonly fn: string;
  readonly caller: CallerName;
  readonly table: string;
  readonly why: string;
}

/** Every one of them. Any other write that lasts is a finding, on the same table too. */
const MEANT_WRITES: readonly MeantWrite[] = [
  {
    fn: 'ops.record_tested_restore',
    caller: 'owner',
    table: 'ops.last_tested_restore',
    why: '0070: the restore drill stamps its date',
  },
];

export interface TableWatch {
  /** What moved since the last look, one line a table, named by the calls made between. */
  look(calls: string): Promise<readonly string[]>;
  /** Before a function call: a look, if the call is meant to write, so its write hides no other. */
  before(fn: string, caller: CallerName): Promise<readonly string[]>;
  /** After it: a look, if the call is meant to write, that passes its one table and no other. */
  after(fn: string, caller: CallerName): Promise<readonly string[]>;
}

/** Every table's checksum, read in one statement. */
async function sums(
  admin: AdminConnection,
  tables: readonly string[],
): Promise<ReadonlyMap<string, string>> {
  const rows = await admin.execute<{ q: string; h: string }>(
    tables
      .map((table) => `select '${table}' as q, ${TABLE_SUM} as h from ${table} t`)
      .join(' union all '),
  );
  return new Map(rows.map((row) => [row.q, row.h]));
}

const meantWrite = (fn: string, caller: CallerName): MeantWrite | undefined =>
  MEANT_WRITES.find((write) => write.fn === fn && write.caller === caller);

/** Watches `tables` from now on. */
export async function watchEveryTable(
  admin: AdminConnection,
  tables: readonly CatalogueTable[],
): Promise<TableWatch> {
  const names = tables.map((table) => table.qualified);
  let known = await sums(admin, names);
  const moved = async (): Promise<readonly string[]> => {
    const now = await sums(admin, names);
    const changed = names.filter((name) => now.get(name) !== known.get(name));
    known = now;
    return changed;
  };
  const look = async (calls: string): Promise<readonly string[]> =>
    (await moved()).map((name) => `${name} changed over the ${calls}`);
  return {
    look,
    before: async (fn, caller) =>
      meantWrite(fn, caller) === undefined
        ? []
        : await look(`function calls before ${fn} by the ${caller}`),
    after: async (fn, caller) => {
      const write = meantWrite(fn, caller);
      if (write === undefined) return [];
      const changed = await moved();
      return [
        ...(changed.includes(write.table) ? [] : [`${fn} by the ${caller} left no write`]),
        ...changed
          .filter((name) => name !== write.table)
          .map((name) => `${name} changed over ${fn} by the ${caller}`),
      ];
    },
  };
}
