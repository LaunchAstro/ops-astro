// SPDX-License-Identifier: AGPL-3.0-only
//
// #2673: every read of record_links leaves ended links out. A contact link
// can end (#2647), and the schema's check `record_links_only_contact_ends`
// lets only a contact link end, so a read of `blocks` or `duplicated_from`
// links never meets an ended one. A read that wants history says so with
// `-- reads ended links on purpose: <why>` right after it.
//
// record-link-reads.ts reads each query of the product source and the
// migrations with Postgres's own parser and names every read of record_links
// that can return an ended link. Each query #2673 lists, every one a text
// scan cleared, is a case below that must be named.

import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseSync } from 'libpg-query';
import { describe, expect, it } from 'vitest';
import { ASSEMBLED } from './record-link-assembled-cases.ts';
import { BUILT } from './record-link-built-cases.ts';
import { FILES, KEEPS, SKIPS, TICKET } from './record-link-reads-cases.ts';
import { REVIEWED } from './record-link-reviewed-cases.ts';
import { ENDING_TYPE, readsKeepingEnded } from './record-link-reads.ts';

const root = fileURLToPath(new URL('../../', import.meta.url));

/** A repository file's text, or undefined when there is none. */
function readFile(path: string): string | undefined {
  try {
    return readFileSync(join(root, path), 'utf8');
  } catch {
    return undefined;
  }
}

const CHECK = 'record_links_only_contact_ends';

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

function sources(): string[] {
  return execFileSync('git', ['ls-files', 'packages', 'apps', 'migrations'], {
    cwd: root,
    encoding: 'utf8',
  })
    .split('\n')
    .filter((file) => /\.(?:ts|tsx|mts|cts|sql)$/u.test(file));
}

/** Each read in one query, held in a TypeScript template as the product holds them. */
const named = (query: string): string[] =>
  readsKeepingEnded('q.ts', `const q = \`${query}\`;`).map((read) => read.at);

/** Every whole-file case: the reader's own, built queries, assembled queries and Sol's review findings. */
const WHOLE_FILES = [...FILES, ...BUILT, ...ASSEMBLED, ...REVIEWED];

describe('every read of record links leaves ended links out', () => {
  it('holds over every query in packages/, apps/ and migrations/', () => {
    const kept = sources().flatMap((file) =>
      readsKeepingEnded(file, readFile(file) ?? '', readFile).map(
        (read) => `${read.at} ${read.why}`,
      ),
    );
    expect(kept).toEqual([]);
  }, 120_000);

  it('the schema lets only a contact link end, and no later migration changes that', () => {
    const touching = sources()
      .filter((file) => file.startsWith('migrations/') && readFile(file)?.includes(CHECK) === true)
      .flatMap((file) =>
        statements(readFile(file) ?? '')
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
      statements(`select ended_at is null or link_type = '${ENDING_TYPE}'`),
      'ResTarget',
    )[0];
    expect(strip(check?.['raw_expr'])).toBe(strip(expected?.['val']));
  });

  it.each(TICKET)('names %s', (_name, query) => {
    expect(named(query)).toEqual(['q.ts:1']);
  });
  it.each(KEEPS)('names %s', (_name, query) => {
    expect(named(query)).toEqual(['q.ts:1']);
  });
  it.each(SKIPS)('passes %s', (_name, query) => {
    expect(named(query)).toEqual([]);
  });
  it.each(WHOLE_FILES)('reads %s', (_name, file, source, expected) => {
    expect(readsKeepingEnded(file, source).map((read) => read.at)).toEqual(expected);
  });
});
