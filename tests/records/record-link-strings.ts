// SPDX-License-Identifier: AGPL-3.0-only
//
// The queries a TypeScript file holds, for record-link-reads.ts (#2673,
// #2695). The file is read with vite's parser. Its queries are its string
// literals and its outermost templates, `+`, `+=`, `[...].join`, `.concat`
// calls and array literals (an array is one assembly: its elements are
// joined by code that runs later). Each is taken apart into pieces: the
// texts a part can take (record-link-resolve.ts), or a part this reader
// cannot resolve. Adjacent known pieces are joined, so `'record' + '_links'`
// is the table's name.
//
// A read needs the table's name in the text that runs, so the decision rests
// on where the name is spelled, never on how the source is spelled:
// - Every piece known: each text naming record_links is judged by the SQL
//   walk when it parses as a statement, cleared when it is only the name,
//   and named otherwise, as a fragment whose rest this reader cannot see.
// - A piece unknown: the query is named when a known text names the table and
//   a known text holds a SQL word or an unknown piece comes before the name.
//   Outside an array, it is also named when a known text holds a SQL word and
//   an unknown piece can stand in a table's name: when some choice of an
//   identifier or nothing for each unknown piece parses that way, or when
//   Postgres's scanner, comments left out, finds one where a table's name
//   begins in a list of tables (after `from`, `join`, `update`, `into`,
//   `using`, `only`, `table`, a comma, a schema's `.` or a bracket of the
//   list) in a sketch that begins as a statement. It is cleared otherwise.
// The code of an unknown piece is read for queries of its own. The limit:
// SQL text carried through code this reader does not resolve (a function
// declaration, a method, another package, an arrow used with unknown
// arguments) is not followed, and a bare name made into SQL there is cleared,
// not named. The fix for that is structural: reads go through a view the
// database enforces (#2695's design, its follow-up ticket).

import { parseSync } from 'libpg-query';
import { isKnown, joinKnown, partlyKnown, pieces } from './record-link-pieces.ts';
import { isGrown, joinMethod, Resolver } from './record-link-resolve.ts';
import { isNode, program, type Scope, type TsNode } from './record-link-scope.ts';
import {
  type Found,
  isTree,
  type KeptRead,
  lineOf,
  list,
  NAMES_TABLE,
  type ReadFile,
} from './record-link-tree.ts';

/** The table's name alone, schema- or database-qualified and quoted or not. */
const ONLY_NAME = /^\s*(?:"?[\w$]+"?\s*\.\s*){0,2}"?record_links"?\s*$/iu;

/** Judge one known text naming record_links: a statement by the walk, the name alone cleared, anything else named. */
function judgeKnown(
  sql: string,
  judge: (sql: string, found: Found) => void,
  found: (why: string) => void,
): void {
  if (ONLY_NAME.test(sql)) return;
  let statements: readonly unknown[] = [];
  try {
    statements = list(parseSync(sql), 'stmts');
  } catch {
    // Not a statement: a fragment, named below.
  }
  if (statements.length === 0) {
    found('a fragment of a query naming record_links, whose rest this reader cannot see');
    return;
  }
  judge(sql, (_byte, why) => found(why));
}

/** Every query of a tree: each string literal, and each outermost template, `+`, `+=` and join call. */
function strings(node: unknown, out: TsNode[] = []): TsNode[] {
  if (Array.isArray(node)) {
    for (const item of node) strings(item, out);
    return out;
  }
  const plus = isNode(node) && node.type === 'BinaryExpression' && node['operator'] === '+';
  const joined = isGrown(node) || joinMethod(node) !== undefined;
  const array = isNode(node) && node.type === 'ArrayExpression';
  if (isNode(node) && (node.type === 'TemplateLiteral' || plus || joined || array)) {
    out.push(node);
    return out;
  }
  if (isNode(node) && node.type === 'Literal' && typeof node['value'] === 'string') out.push(node);
  if (isTree(node)) for (const value of Object.values(node)) strings(value, out);
  return out;
}

/**
 * Why a query with an unknown piece can read record_links (`partlyKnown`).
 * The code of each unknown piece is added to `queries`, for queries of its
 * own.
 */
function judgeUnknown(
  node: TsNode,
  resolver: Resolver,
  scope: Scope,
  tableUnknown: (sql: string, mark: string) => boolean,
  queries: TsNode[],
): 'query' | 'table' | undefined {
  const all = pieces(node, resolver, scope);
  for (const piece of all) {
    if (!isKnown(piece) && isTree(piece.unknown)) strings(Object.values(piece.unknown), queries);
  }
  // An array's elements are joined only by code that runs later: its holes place nothing.
  return partlyKnown(joinKnown(all), tableUnknown, node.type !== 'ArrayExpression');
}

/**
 * Each read of record_links in a TypeScript file's queries that can return
 * an ended link, judged by `judge` (record-link-reads.ts's judgeSql).
 */
export function judgeTypeScript(
  file: string,
  source: string,
  read: ReadFile,
  judge: (sql: string, found: Found) => void,
  tableUnknown: (sql: string, mark: string) => boolean,
): KeptRead[] {
  const tree = program(file, source);
  if (tree === undefined) {
    return NAMES_TABLE.test(source)
      ? [{ at: `${file}:1`, why: 'TypeScript that does not parse' }]
      : [];
  }
  const resolver = new Resolver(read);
  const scope = resolver.scope(file, source) ?? {
    constants: new Map(),
    imports: new Map(),
    bindings: new Map(),
    stable: new Set<string>(),
  };
  const found = new Set<string>();
  const queries = strings(tree);
  for (let i = 0; i < queries.length; i += 1) {
    const node = queries[i] as TsNode;
    const at = `${file}:${lineOf(source, node.start)}`;
    let texts: string[];
    try {
      texts = resolver.texts(node, scope, new Map());
    } catch (error) {
      const part = error instanceof Error && error.name === 'Unresolved' ? error.message : 'a part';
      const why = judgeUnknown(node, resolver, scope, tableUnknown, queries);
      if (why === 'query') {
        found.add(`${at}\ta query built from ${part}, which this reader cannot resolve`);
      } else if (why === 'table') {
        found.add(`${at}\ta table named by ${part}, which this reader cannot resolve`);
      }
      continue;
    }
    for (const sql of texts.filter((each) => NAMES_TABLE.test(each))) {
      judgeKnown(sql, judge, (why) => found.add(`${at}\t${why}`));
    }
  }
  return [...found].map((each) => {
    const [at = '', why = ''] = each.split('\t');
    return { at, why };
  });
}
