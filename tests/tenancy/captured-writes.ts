// SPDX-License-Identifier: AGPL-3.0-only
//
// Whether a captured statement writes a table, for runtime-statements.test.ts
// (#2705).

/** The verb of a write. */
export type Verb = 'insert' | 'update';

const IDENT = String.raw`[A-Za-z0-9_$]|[^\x00-\x7F]`;
const AFTER_TABLE = String.raw`(?=[\s(]|$)`;

/** Whether `sql` writes `table` with `verb`, named with or without the `public` schema. */
export function writes(sql: string, verb: Verb, table: string): boolean {
  const words = verb === 'insert' ? 'insert into' : 'update';
  return new RegExp(`(?<!${IDENT})${words} (?:public\\.)?${table}${AFTER_TABLE}`, 'u').test(
    sql.toLowerCase(),
  );
}
