// SPDX-License-Identifier: AGPL-3.0-only
//
// D06 says a refused request leaves every table as it was, so its look must hold every table. Here
// the look itself is given a made-up database in which one table can't be found, and must go red.

import { describe, expect, it } from 'vitest';
import { REFUSAL_LOGS, durableProbe } from './d06-cases.ts';
import { installedTables, tablesMade } from './d06-tables.ts';
import type { Harness } from './role-case-harness.ts';

const LOGS = ['audit_events', 'authentication_attempts', 'operations'];
const all = installedTables();

/** A database with every installed table but `hidden`, which answers the look's own statements. */
function databaseWithout(hidden?: string): Harness {
  const execute = async (sql: string): Promise<readonly object[]> => {
    if (sql.includes('from pg_tables')) {
      const asked = (table: string): boolean =>
        sql.includes(table.startsWith('ops.') ? `'ops'` : `'public'`);
      return await Promise.resolve(
        all.filter((table) => table !== hidden && asked(table)).map((name) => ({ name })),
      );
    }
    const compared = [...sql.matchAll(/select '([^']+)' as t/gu)].map((hit) => hit[1]);
    return await Promise.resolve(compared.map((t) => ({ t, v: '1:1' })));
  };
  return { world: { db: { admin: { execute } } } } as unknown as Harness;
}

describe('the look D06 compares', () => {
  it('holds every table of both schemas but the three logs a refusal writes', async () => {
    expect([...REFUSAL_LOGS].toSorted()).toStrictEqual(LOGS);
    const look = await durableProbe(databaseWithout());
    expect(Object.keys((await look()).tables).toSorted()).toStrictEqual(
      all.filter((table) => !LOGS.includes(table)),
    );
  });

  it.each(all.filter((table) => !LOGS.includes(table)))('is refused without %s', async (table) => {
    await expect(durableProbe(databaseWithout(table))).rejects.toThrow(
      `D06 does not look at: ${table}`,
    );
  });
});

describe('the tables the migrations make', () => {
  it('are read in both schemas, and a dropped or only mentioned one is none', () => {
    expect(all).toEqual(expect.arrayContaining(['records', 'ops.mail_jobs', 'ops.slots']));
    expect(
      tablesMade([
        'create table public.a (id int);\ncreate table if not exists ops.b(\n-- create table ops.c (',
        'drop table public.a;',
      ]),
    ).toStrictEqual(['ops.b']);
  });

  it.each(['create table loose (id int);', `execute format('create table %I (id int)', name);`])(
    'are never guessed: %s',
    (text) => {
      expect(() => tablesMade([text])).toThrow("D06 can't tell which table");
    },
  );
});
