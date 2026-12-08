// SPDX-License-Identifier: AGPL-3.0-only
//
// The reader behind link-reads-skip-ended-links.test.ts: which reads of
// record_links in a source file can return an ended link (#2673).
//
// A text scan cannot tell a filter from a selected expression, so each query
// is read with Postgres's own parser (libpg-query: the server's grammar
// compiled to WebAssembly) and its tree is walked. A read is a `record_links`
// range in a FROM (a select's or an update's) or a delete's USING; a merge
// from it and a copy out of it are named outright. A write's own target is
// not a read. A read is cleared only when one of these holds:
//   1. a top-level AND conjunct of its own select's WHERE, or of the ON of a
//      join that drops or nulls its row when the ON fails, is
//      `<alias>.ended_at IS NULL` on that range (unqualified only when the
//      range is its select's whole FROM);
//   2. such a conjunct is `<alias>.link_type = '<type>'`, or `IN` a list of
//      literals, naming only types other than the one that ends;
//   3. the read is followed at once by `-- reads ended links on purpose: <why>`.
// Anything else is named: the test under NOT, OR, CASE or a subquery, in a
// select list, or in the ON of an outer join's kept side; renamed columns; a
// statement that does not parse; a query built from a part this reader
// cannot resolve. An update or delete that returns rows reads its target.
// As a cross-check, every range of record_links anywhere in a statement must
// be a read the walk judged or a write's or a definition's own target, so a
// shape the walk does not know is named, never passed.

import { loadModule, parseSync, scanSync } from 'libpg-query';
import { judgeRun, type Statement } from './record-link-bodies.ts';
import { isLinks, rangesOfTable, tableUnknown } from './record-link-places.ts';
import { judgeTypeScript } from './record-link-strings.ts';
import {
  charOffset,
  child,
  type Found,
  isTree,
  type KeptRead,
  lineOf,
  list,
  location,
  type ReadFile,
  TABLE,
  text,
  type Tree,
  words,
} from './record-link-tree.ts';

/** The link type the schema lets end; every other type stays live. */
export const ENDING_TYPE = 'contact';

export type { KeptRead, ReadFile } from './record-link-tree.ts';

await loadModule();

const ON_PURPOSE = /^--\s*reads ended links on purpose:\s*\S/u;
const KEEPS =
  'can return an ended link: no top-level `ended_at is null`, no never-ending type, no marker';

/**
 * A record_links range and the ON conditions that filter every row it gives.
 * `hidden` when a join alias above it renames its columns: the select's
 * WHERE then cannot name them, so only the ONs inside that join count.
 */
interface Range {
  readonly node: Tree;
  readonly filters: readonly unknown[];
  readonly lone: boolean;
  readonly hidden: boolean;
}

/**
 * The record_links ranges under one FROM item, each with the ON conditions
 * that filter it: an inner join's ON filters both sides, a left join's only
 * the side it nulls, a right join's its left side, and a full join's neither.
 * A sampled range is the range it samples.
 */
function rangesIn(
  item: unknown,
  filters: readonly unknown[],
  out: Range[],
  shape: { readonly lone: boolean; readonly hidden: boolean },
): void {
  const sampled = child(child(item, 'RangeTableSample')?.['relation'], 'RangeVar');
  const range = child(item, 'RangeVar') ?? sampled;
  if (isLinks(range)) out.push({ node: range, filters, ...shape });
  const join = child(item, 'JoinExpr');
  if (join === undefined) return;
  const aliased = join['alias'] !== undefined;
  const above = aliased ? [] : filters;
  const on = join['quals'] === undefined ? [] : [join['quals']];
  const kind = text(join, 'jointype');
  const left = kind === 'JOIN_INNER' || kind === 'JOIN_RIGHT' ? [...above, ...on] : above;
  const right = kind === 'JOIN_INNER' || kind === 'JOIN_LEFT' ? [...above, ...on] : above;
  const inner = { lone: false, hidden: shape.hidden || aliased };
  rangesIn(join['larg'], left, out, inner);
  rangesIn(join['rarg'], right, out, inner);
}

/** A condition's top-level AND conjuncts: nested ANDs flattened, nothing under NOT or OR. */
function conjuncts(condition: unknown): readonly unknown[] {
  const bool = child(condition, 'BoolExpr');
  if (bool !== undefined && text(bool, 'boolop') === 'AND_EXPR') {
    return list(bool, 'args').flatMap((arg) => conjuncts(arg));
  }
  return condition === undefined ? [] : [condition];
}

/** Whether `node` is the column `column` of this range. */
function isColumn(node: unknown, range: Range, column: string): boolean {
  const fields = words(list(child(node, 'ColumnRef'), 'fields'));
  if (fields === undefined || fields.at(-1) !== column) return false;
  const qualifier = fields.slice(0, -1).join('.');
  if (qualifier === '') return range.lone;
  const alias = text(child(range.node, 'alias'), 'aliasname');
  if (alias !== undefined) return qualifier === alias;
  const written = ['catalogname', 'schemaname', 'relname'].map((key) => text(range.node, key));
  return (
    qualifier === TABLE || qualifier === written.filter((word) => word !== undefined).join('.')
  );
}

/** A string literal, bare or cast. */
function literal(node: unknown): string | undefined {
  const cast = child(node, 'TypeCast');
  return text(child(child(cast === undefined ? node : cast['arg'], 'A_Const'), 'sval'), 'sval');
}

/** The link types a conjunct confines this range to; undefined when it confines it to none. */
function typesNamed(conjunct: unknown, range: Range): readonly string[] | undefined {
  const test = child(conjunct, 'A_Expr');
  if (test === undefined || words(list(test, 'name'))?.join('.') !== '=') return undefined;
  const [lexpr, rexpr] = [test['lexpr'], test['rexpr']];
  if (text(test, 'kind') === 'AEXPR_OP') {
    const type = isColumn(lexpr, range, 'link_type')
      ? literal(rexpr)
      : isColumn(rexpr, range, 'link_type')
        ? literal(lexpr)
        : undefined;
    return type === undefined ? undefined : [type];
  }
  if (text(test, 'kind') !== 'AEXPR_IN' || !isColumn(lexpr, range, 'link_type')) return undefined;
  const types = list(child(rexpr, 'List'), 'items').map((item) => literal(item));
  return types.length > 0 && types.every((type) => type !== undefined)
    ? (types as string[])
    : undefined;
}

/** Whether the read's own text (`[public.]record_links [[as] alias]`) is followed at once by the marker. */
function markedOnPurpose(sql: string, range: Range): boolean {
  const tokens = scanSync(sql).tokens;
  const first = tokens.findIndex((token) => token.start === location(range.node));
  if (first === -1) return false;
  let next = first + (text(range.node, 'schemaname') === undefined ? 1 : 3);
  if (child(range.node, 'alias') !== undefined) {
    next += tokens[next]?.text.toLowerCase() === 'as' ? 2 : 1;
  }
  const comment = tokens[next];
  return comment?.tokenName === 'SQL_COMMENT' && ON_PURPOSE.test(comment.text);
}

/** Why a range can return an ended link, or undefined when it cannot. */
function keepsEnded(sql: string, range: Range, where: unknown): string | undefined {
  if (list(child(range.node, 'alias'), 'colnames').length > 0) {
    return 'renames the columns of record_links, so its ended_at cannot be told';
  }
  const conditions = range.hidden ? range.filters : [where, ...range.filters];
  const all = conditions.flatMap((condition) => conjuncts(condition));
  const live = all.some((conjunct) => {
    const test = child(conjunct, 'NullTest');
    return text(test, 'nulltesttype') === 'IS_NULL' && isColumn(test?.['arg'], range, 'ended_at');
  });
  const confined = all.some((conjunct) => {
    const types = typesNamed(conjunct, range);
    return types !== undefined && !types.includes(ENDING_TYPE);
  });
  return live || confined || markedOnPurpose(sql, range) ? undefined : KEEPS;
}

/** A merge from record_links or a copy out of it reads every link: named outright. */
function judgeWhole(node: Tree, found: Found, seen: number[]): void {
  const source = child(child(node, 'MergeStmt')?.['sourceRelation'], 'RangeVar');
  if (isLinks(source)) {
    seen.push(location(source));
    found(location(source), 'a merge from every link');
  }
  const copy = child(node, 'CopyStmt');
  const copied = child(copy, 'relation');
  if (copy !== undefined && copy['is_from'] !== true && isLinks(copied)) {
    seen.push(location(copied));
    found(location(copied), 'a copy out of every link');
  }
}

/** Visit every node of one statement, judging each read and each body or string it runs. */
function visit(
  sql: string,
  node: unknown,
  statement: Statement,
  found: Found,
  seen: number[],
): void {
  if (Array.isArray(node)) {
    for (const item of node) visit(sql, item, statement, found, seen);
    return;
  }
  if (!isTree(node)) return;
  // A set operation's two sides are select bodies with no wrapper of their own.
  const sides =
    typeof node['op'] === 'string'
      ? [node['larg'], node['rarg']].filter((side) => isTree(side))
      : [];
  const bodies: (readonly [Tree | undefined, string])[] = [
    [child(node, 'SelectStmt'), 'fromClause'],
    ...sides.map((side) => [side, 'fromClause'] as const),
    [child(node, 'UpdateStmt'), 'fromClause'],
    [child(node, 'DeleteStmt'), 'usingClause'],
  ];
  for (const [stmt, from] of bodies) {
    const items = list(stmt, from);
    const ranges: Range[] = [];
    for (const item of items)
      rangesIn(item, [], ranges, { lone: items.length === 1, hidden: false });
    // An update or delete that returns rows reads its own target too.
    const target = child(stmt, 'relation');
    const returning = [
      ...list(stmt, 'returningList'),
      ...list(child(stmt, 'returningClause'), 'exprs'),
    ];
    if (isLinks(target) && returning.length > 0) {
      ranges.push({ node: target, filters: [], lone: items.length === 0, hidden: false });
    }
    for (const range of ranges) {
      seen.push(location(range.node));
      const why = keepsEnded(sql, range, stmt?.['whereClause']);
      if (why !== undefined) found(location(range.node), why);
    }
  }
  judgeWhole(node, found, seen);
  judgeRun(node, statement, judgeSql, found);
  for (const each of Object.values(node)) visit(sql, each, statement, found, seen);
}

/** Judge every statement of one SQL text; each finding is a byte offset into it. */
export function judgeSql(sql: string, found: Found): void {
  let stmts: readonly unknown[];
  try {
    stmts = list(parseSync(sql), 'stmts');
  } catch {
    found(0, 'SQL that does not parse');
    return;
  }
  const bytes = Buffer.from(sql, 'utf8');
  const seen: number[] = [];
  for (const each of stmts) {
    const start =
      isTree(each) && typeof each['stmt_location'] === 'number' ? each['stmt_location'] : 0;
    const length = isTree(each) && typeof each['stmt_len'] === 'number' ? each['stmt_len'] : 0;
    const end = length === 0 ? bytes.length : start + length;
    const statement = { start, text: bytes.subarray(start, end).toString('utf8') };
    visit(sql, child(each, 'stmt'), statement, found, seen);
  }
  const ranges = rangesOfTable(stmts);
  for (const byte of ranges.all) {
    if (!seen.includes(byte) && !ranges.placed.includes(byte)) {
      found(byte, 'a read of record_links this reader could not place');
    }
  }
}

/** No module to import from: a query's constants come from its own file alone. */
const NO_MODULES: ReadFile = (path) => new Map<string, string>().get(path);

/**
 * Each read of record_links in `source` that can return an ended link, as
 * `<file>:<line>` and why. A `.sql` file is read whole; a TypeScript file's
 * queries are its strings and templates (record-link-strings.ts). `read`
 * gives the modules a template's constants are imported from.
 */
export function readsKeepingEnded(
  file: string,
  source: string,
  read: ReadFile = NO_MODULES,
): KeptRead[] {
  if (!file.endsWith('.sql')) {
    if (!/record_links|\$\{/iu.test(source)) return [];
    return judgeTypeScript(file, source, read, judgeSql, tableUnknown);
  }
  if (!/record_links/iu.test(source)) return [];
  const found: KeptRead[] = [];
  judgeSql(source, (byte, why) => {
    found.push({ at: `${file}:${lineOf(source, charOffset(source, byte))}`, why });
  });
  return found;
}
