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

/** The words a statement begins with, those that open a list of tables, and those that end one. */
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
const OPENS = new Set(['from', 'join', 'update', 'into', 'using', 'only', 'table']);
const ENDS = new Set([
  'where',
  'on',
  'set',
  'values',
  'group',
  'having',
  'order',
  'limit',
  'offset',
  'fetch',
  'for',
  'window',
  'union',
  'intersect',
  'except',
  'returning',
  'select',
  ';',
]);
/** Where a table's name can begin inside an open list: after these, a name is a table, not an alias. */
const NAME_AFTER = new Set([...OPENS, ',', '(', '.']);
/** A bracket opened after these, in an open list, holds tables too: `from (`, `only (`, `, (`. */
const KEEPS_OPEN = new Set(['from', 'join', 'only', ',', '(']);

/** One bracket of a sketch, as tableInList reads it. */
type Level = { query: boolean; open: boolean; paused: boolean };

/** Whether a word opens a list of tables here, not `is distinct from` or `for update`. */
const opens = (word: string, before: string | undefined): boolean =>
  OPENS.has(word) &&
  !(word === 'from' && before === 'distinct') &&
  !(word === 'update' && ['for', 'key', 'do'].includes(before ?? ''));

/** Move a sketch's brackets and lists of tables on by one word that is not a placeholder. */
function advance(levels: Level[], word: string, before: string | undefined, first: boolean): void {
  const level = levels.at(-1) as Level;
  if (word === '(') {
    const table = level.open && KEEPS_OPEN.has(before ?? '');
    levels.push({ query: table, open: table, paused: false });
  } else if (word === ')') {
    if (levels.length > 1) levels.pop();
  } else if (STATEMENT.has(word) && before === '(' && !first) {
    level.query = true;
    level.open = OPENS.has(word) && word !== 'select';
    level.paused = false;
  } else if ((level.query || level.open) && opens(word, before)) {
    level.open = true;
    level.paused = false;
  } else if (word === ',' && level.paused) {
    level.open = true;
    level.paused = false;
  } else if (ENDS.has(word)) {
    level.paused = word === 'on' && level.open && before !== 'distinct';
    level.open = false;
  }
}

/**
 * Whether a sketch that begins as a statement holds a placeholder where a
 * table's name begins in a FROM, a join, an update, an insert's INTO or a
 * USING: right after the word that opens the list, a comma, a schema's `.`
 * or a bracket of the list, so a schema, a quoted schema, `only (`, a comma
 * or a comment before it changes nothing. Read with Postgres's scanner,
 * comments left out, so a sketch the parser cannot read still places its
 * table (#2695, D2695-7, S2726-3, S2726-4). Each bracket keeps its own list:
 * a column list, a call's arguments and a condition's brackets hold none,
 * and a list opens only in a statement or subquery, never in a call's
 * arguments (`extract(epoch from x)`). A join's ON pauses the list rather
 * than ending it: a comma at the same bracket after the condition opens it
 * again (S2726-4), while WHERE and the other clause words end it.
 */
export function tableInList(sql: string, mark: string): boolean {
  let tokens: readonly { readonly text: string; readonly tokenName?: string }[];
  try {
    tokens = scanSync(sql).tokens;
  } catch {
    return false;
  }
  const words = tokens
    .filter((token) => !['SQL_COMMENT', 'C_COMMENT'].includes(token.tokenName ?? ''))
    .map((token) => token.text.toLowerCase());
  if (!STATEMENT.has(words.find((word) => word !== '(') ?? '')) return false;
  // One entry per bracket: whether it is a statement, whether a list of tables
  // is open in it, and whether a join's ON has paused that list until a comma.
  const levels: Level[] = [{ query: true, open: false, paused: false }];
  for (const [i, word] of words.entries()) {
    const level = levels.at(-1) as Level;
    const before = words[i - 1];
    if (word.includes(mark)) {
      if (level.open && NAME_AFTER.has(before ?? '')) return true;
    } else {
      advance(levels, word, before, i === 0);
    }
  }
  return false;
}
