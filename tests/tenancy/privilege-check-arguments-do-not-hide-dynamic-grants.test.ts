// SPDX-License-Identifier: AGPL-3.0-only
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { splitStatements } from '../../packages/core-records/src/tenancy/statements.ts';
import { columnGrants } from './migration-column-grants.ts';
import { tokens } from './sql-tokens.ts';

const checks = [
  ["has_schema_privilege('r', 's', 'USAGE WITH GRANT OPTION')", 'USAGE WITH GRANT OPTION'],
  ["has_table_privilege('r', 's.t', 'SELECT WITH GRANT OPTION')", 'SELECT WITH GRANT OPTION'],
  ["has_column_privilege('r', 's.t', 'c', 'UPDATE WITH GRANT OPTION')", 'UPDATE WITH GRANT OPTION'],
  [
    "has_function_privilege('r', 's.f()', 'EXECUTE WITH GRANT OPTION')",
    'EXECUTE WITH GRANT OPTION',
  ],
] as const;
const read = (sql: string) => columnGrants(splitStatements(sql));

it.each(checks)('accepts only the standalone privilege argument of %s', (call) => {
  expect(read(`select ${call}`)).toEqual([]);
  expect(read(`do $$ begin if pg_catalog.${call} then null; end if; end $$`)).toEqual([]);
  // Built-in overloads may omit the role, but the privilege remains last.
  expect(read(`select ${call.replace("'r', ", '')}`)).toEqual([]);
});

it.each(checks)('refuses the privilege literal outside %s', (call, literal) => {
  const plants = [
    `select '${literal}'`,
    `do $$ begin execute '${literal}'; end $$`,
    `select format('${literal}')`,
    `do $$ begin execute format('${literal}'); end $$`,
    `select ${call.replace(literal, 'grant update (c) on s.t to r')}`,
    `select '${literal}' || 'x'`,
    `select ${call.replace(`'${literal}'`, `'${literal}' || 'x'`)}`,
    `select other.${call}`,
    `select "${call.slice(0, call.indexOf('('))}"${call.slice(call.indexOf('('))}`,
    `select other_check('r', '${literal}')`,
    `select has_schema_privilege('${literal}', 'USAGE')`,
    `select has_schema_privilege(schema => 's', 'USAGE WITH GRANT OPTION')`,
  ];
  for (const sql of plants) expect(() => read(sql), sql).toThrow();
});

it.each(checks)('refuses a real dynamic grant beside %s', (call) => {
  expect(() =>
    read(`do $$ begin perform ${call};
      execute 'grant update (secret) on s.t to r'; end $$`),
  ).toThrow(/quoted SQL/u);
  expect(() =>
    read(`do $$ begin perform ${call};
      execute format('grant %s on s.t to r', 'update (secret)'); end $$`),
  ).toThrow();
});

it('still refuses a real conditional column grant beside a privilege check', () => {
  expect(() =>
    read(`do $$ begin if has_table_privilege('s.t','SELECT WITH GRANT OPTION')
      then grant update (secret) on s.t to r; end if; end $$`),
  ).toThrow(/quoted SQL/u);
});

it('reads and names all three conditional receiver grants without changing their contract', () => {
  const sql = readFileSync('migrations/20261221045329_live_receiver_role.sql', 'utf8');
  // These are schema, table and function grants, not column grants.
  expect(read(sql)).toEqual([]);
  const grants = splitStatements(sql).flatMap((statement) =>
    tokens(statement)
      .filter((token) => token.kind === 'quoted')
      .flatMap((token) => splitStatements(token.text).map((piece) => tokens(piece)))
      .map((body) => body.slice(body.findIndex((token) => token.text === 'grant')))
      .filter((body) => body[0]?.text === 'grant')
      .map((body) => body.map((token) => token.text).join(' ')),
  );
  expect(grants).toEqual([
    'grant usage on schema public , realtime to ops_astro_live_receiver',
    'grant select on realtime . messages to ops_astro_live_receiver',
    'grant execute on function public . ops_live_may_receive ( text ) to ops_astro_live_receiver',
  ]);
});
