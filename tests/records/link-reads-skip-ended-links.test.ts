// SPDX-License-Identifier: AGPL-3.0-only
//
// Every read of record links leaves ended links out. A contact link can end,
// and the database keeps an ended one out of the application's reads: the
// application role holds nothing on `record_links`, and reads and writes
// links through `live_record_links`, or sees history through
// `contact_link_history` (tests/records/live-record-links.test.ts proves that
// at the database). So the check here is plain: no product query names
// `record_links` itself. And the schema still lets only a contact link end,
// so the map functions that read `blocks` links as their own role never meet
// an ended one.

import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadModule, parseSync } from 'libpg-query';
import { beforeAll, describe, expect, it } from 'vitest';

const root = fileURLToPath(new URL('../../', import.meta.url));

const read = (path: string): string => readFileSync(join(root, path), 'utf8');

const CHECK = 'record_links_only_contact_ends';

/** A SQL keyword, then the table itself, schema-qualified or not, quoted or not. */
const NAMES_THE_TABLE =
  /\b(?:from|join|into|update|table|using)\s+(?:"?public"?\s*\.\s*)?"?record_links"?(?![\w$])/giu;

type Tree = Readonly<Record<string, unknown>>;
const isTree = (value: unknown): value is Tree =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** The statements of a SQL text, each as `{ <kind>: tree }`. */
const statements = (sql: string): Tree[] =>
  (parseSync(sql).stmts ?? []).map((each) => each.stmt as unknown).filter((stmt) => isTree(stmt));

/** Every node of a kind anywhere under a tree. */
function nodes(tree: unknown, kind: string, out: Tree[] = []): Tree[] {
  if (Array.isArray(tree)) {
    for (const item of tree) nodes(item, kind, out);
  } else if (isTree(tree)) {
    const node = tree[kind];
    if (isTree(node)) out.push(node);
    for (const value of Object.values(tree)) nodes(value, kind, out);
  }
  return out;
}

/** A parse tree without its locations, to compare two by shape. */
const strip = (tree: unknown): string =>
  JSON.stringify(tree, (key, value: unknown) => (key === 'location' ? undefined : value));

function sources(...folders: string[]): string[] {
  return execFileSync('git', ['ls-files', ...folders], { cwd: root, encoding: 'utf8' })
    .split('\n')
    .filter((file) => /\.(?:ts|tsx|mts|cts|js|mjs|sql)$/u.test(file));
}

/** Each place a text names the table after a SQL keyword, as `file:line`. */
function namings(file: string, text: string): string[] {
  return [...text.matchAll(NAMES_THE_TABLE)].map(
    (match) => `${file}:${String(text.slice(0, match.index).split('\n').length)}`,
  );
}

/** The check that only a contact link may end, added once and never changed. */
function onlyAContactEnds(): void {
  const touching = sources('migrations')
    .filter((file) => read(file).includes(CHECK))
    .flatMap((file) =>
      statements(read(file))
        .filter((stmt) => JSON.stringify(stmt).includes(CHECK))
        .map((stmt) => ({ file, stmt })),
    );
  const commands = touching.flatMap(({ file, stmt }) =>
    nodes(stmt, 'AlterTableCmd')
      .filter((cmd) => JSON.stringify(cmd).includes(CHECK))
      .map((cmd) => [file, cmd['subtype']]),
  );
  expect(touching.map(({ file, stmt }) => [file, Object.keys(stmt)[0]])).toEqual([
    ['migrations/20261208090000_contact_links.sql', 'AlterTableStmt'],
  ]);
  expect(commands).toEqual([['migrations/20261208090000_contact_links.sql', 'AT_AddConstraint']]);
  const check = nodes(touching[0]?.stmt, 'Constraint').find((each) => each['conname'] === CHECK);
  const expected = nodes(
    statements(`select ended_at is null or link_type = 'contact'`),
    'ResTarget',
  )[0];
  expect(strip(check?.['raw_expr'])).toBe(strip(expected?.['val']));
}

describe('every read of record links leaves ended links out', () => {
  beforeAll(async () => {
    await loadModule();
  });

  it('no product query names record_links itself', () => {
    const named = sources('packages', 'apps').flatMap((file) => namings(file, read(file)));
    expect(named).toEqual([]);
  });

  it.each([
    ['a read', 'const q = `select id from public.record_links where business_id = $1`;'],
    [
      'a join',
      'const q = `select 1 from records r join record_links l on l.from_record_id = r.id`;',
    ],
    ['a quoted name', 'const q = `delete from "public"."record_links" where id = $1`;'],
    ['a write', "const q = 'update public.record_links set role = $2 where id = $1';"],
    ['an insert', 'const q = `insert into record_links (id) values ($1)`;'],
  ])('names %s of the table', (_name, text) => {
    expect(namings('q.ts', text)).toEqual(['q.ts:1']);
  });

  it.each([
    ['the live view', 'const q = `select id from public.live_record_links where id = $1`;'],
    ['the history function', 'const q = `select role from public.contact_link_history($1, $2)`;'],
    ['a constraint name', "const check = 'record_links_only_contact_ends';"],
    ['a table name in a list', "writing(client('record_links'))"],
  ])('passes %s', (_name, text) => {
    expect(namings('q.ts', text)).toEqual([]);
  });

  it(
    'the schema lets only a contact link end, and no later migration changes that',
    onlyAContactEnds,
  );
});
