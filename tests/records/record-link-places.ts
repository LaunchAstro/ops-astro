// SPDX-License-Identifier: AGPL-3.0-only
//
// Where a range of record_links sits in a statement, for record-link-reads.ts
// (#2673): which ranges are a write's or a definition's own target rather
// than a read, so every other range must be a read the walk judged; and
// whether a sketched TypeScript query reads a table this reader cannot name.

import { parseSync, scanSync } from 'libpg-query';
import { child, isTree, location, TABLE, text, type Tree } from './record-link-tree.ts';

/** A range of record_links, in any schema or database: unsure is named, never passed. */
export const isLinks = (node: Tree | undefined): node is Tree =>
  node !== undefined && text(node, 'relname') === TABLE;

/**
 * Where a range of record_links is written to or defined rather than read:
 * a statement kind and the field that holds it. Every other range of the
 * table must be a read the walk judged.
 */
const NOT_READ: readonly (readonly [string, string])[] = [
  ['InsertStmt', 'relation'],
  ['UpdateStmt', 'relation'],
  ['DeleteStmt', 'relation'],
  ['MergeStmt', 'relation'],
  ['CopyStmt', 'relation'],
  ['CreateStmt', 'relation'],
  ['AlterTableStmt', 'relation'],
  ['IndexStmt', 'relation'],
  ['CreateTrigStmt', 'relation'],
  ['RuleStmt', 'relation'],
  ['RenameStmt', 'relation'],
  ['CreatePolicyStmt', 'table'],
  ['AlterPolicyStmt', 'table'],
  ['GrantStmt', 'objects'],
  ['LockStmt', 'relations'],
  ['TruncateStmt', 'relations'],
];

/**
 * Every range of record_links under a tree, as byte offsets, and those in a
 * NOT_READ place. A range sits bare in a typed field (`relation`) and
 * wrapped as `{ RangeVar }` in a list of nodes; both are counted once, bare.
 */
export function rangesOfTable(
  tree: unknown,
  match: (range: Tree | undefined) => boolean = isLinks,
  all: number[] = [],
  placed: number[] = [],
): { all: number[]; placed: number[] } {
  if (Array.isArray(tree)) {
    for (const item of tree) rangesOfTable(item, match, all, placed);
    return { all, placed };
  }
  if (!isTree(tree)) return { all, placed };
  if (typeof tree['relpersistence'] === 'string' && match(tree)) all.push(location(tree));
  for (const [kind, field] of NOT_READ) {
    const held = child(tree, kind)?.[field];
    for (const each of Array.isArray(held) ? held : [held]) {
      const range = child(each, 'RangeVar') ?? (isTree(each) ? each : undefined);
      if (match(range)) placed.push(location(range));
    }
  }
  for (const value of Object.values(tree)) rangesOfTable(value, match, all, placed);
  return { all, placed };
}

/**
 * Whether a sketched query parses with a placeholder in a table's name (its
 * relation, schema or catalogue): whole, or as the FROM clause or the join of
 * a query it is a fragment of. `mark` begins every placeholder and no known
 * text of the query (record-link-strings.ts).
 */
export function tableUnknown(sql: string, mark: string): boolean {
  const isHole = (range: Tree | undefined): boolean =>
    ['relname', 'schemaname', 'catalogname'].some(
      (key) => text(range, key)?.includes(mark) === true,
    );
  return [sql, `select * ${sql}`, `select * from t ${sql}`].some((each) => {
    let tree: unknown;
    try {
      tree = parseSync(each);
    } catch {
      return false;
    }
    const holes = rangesOfTable(tree, isHole);
    return holes.all.some((byte) => !holes.placed.includes(byte));
  });
}

/** The words a statement begins with, and those a table's name follows. */
const STATEMENT = new Set([
  'select',
  'with',
  'insert',
  'update',
  'delete',
  'merge',
  'copy',
  'table',
]);
const BEFORE_TABLE = new Set(['from', 'join', 'update', 'into', 'using', 'only', 'table']);

/**
 * Whether a sketch that begins as a statement has a placeholder right after
 * a word a table's name follows (`from`, `join`, `update`, `into`, `using`,
 * `only`, `table`): read by Postgres's scanner, so a sketch the parser
 * cannot read whole still places its table (#2695, D2695-7).
 */
export function tableAfterWord(sql: string, mark: string): boolean {
  let tokens: readonly { readonly text: string }[];
  try {
    tokens = scanSync(sql).tokens;
  } catch {
    return false;
  }
  const words = tokens.map((token) => token.text.toLowerCase());
  if (!STATEMENT.has(words[0] ?? '')) return false;
  return words.some(
    (word, i) => i > 0 && word.includes(mark) && BEFORE_TABLE.has(words[i - 1] ?? ''),
  );
}
