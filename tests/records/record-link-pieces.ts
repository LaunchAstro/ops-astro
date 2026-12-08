// SPDX-License-Identifier: AGPL-3.0-only
//
// A TypeScript query taken apart into pieces, for record-link-strings.ts
// (#2695): the texts each part can take (record-link-resolve.ts), or a part
// this reader cannot resolve; and whether a query with an unknown piece can
// read record_links.

import { parseSync } from 'libpg-query';
import { tableAfterWord } from './record-link-places.ts';
import {
  isGrown,
  joinedParts,
  joinMethod,
  MOST_TEXTS,
  type Resolver,
  WRAPS,
} from './record-link-resolve.ts';
import { isNode, type Scope, type TsNode } from './record-link-scope.ts';
import { child, list, NAMES_TABLE, text } from './record-link-tree.ts';

/** A word that only SQL puts beside a table's name. */
const SQL_WORD =
  /\b(?:select|from|join|delete|update|insert|with|copy|merge|table|where|using|into|returning)\b/iu;
/** Past this many unknown pieces, or this many sketches, a query with a SQL word is named. */
const MOST_HOLES = 10;
const MOST_SKETCHES = 4096;

/** A piece of a query: the texts it can take (`many` past MOST_TEXTS), or a part that does not resolve. */
export type Known = { readonly texts: readonly string[]; readonly many?: boolean };
export type Piece = Known | { readonly unknown: unknown };

export const isKnown = (piece: Piece): piece is Known => 'texts' in piece;

/** Whether an expression resolves to text, so `.concat` on it joins text. */
function isText(node: unknown, resolver: Resolver, scope: Scope): boolean {
  try {
    resolver.texts(node, scope, new Map());
    return true;
  } catch {
    return false;
  }
}

/** Whether an element resolves to text that is a whole statement: a query of its own, not a piece. */
function isStatement(node: unknown, resolver: Resolver, scope: Scope): boolean {
  try {
    return resolver
      .texts(node, scope, new Map())
      .some((each) => list(parseSync(each), 'stmts').length > 0);
  } catch {
    return false;
  }
}

/** The operands a `+`, `+=`, `[...].join` or text `.concat` joins, in order; undefined for anything else. */
function operands(node: unknown, resolver: Resolver, scope: Scope): unknown[] | undefined {
  const plus = isNode(node) && node.type === 'BinaryExpression' && node['operator'] === '+';
  if (plus || isGrown(node)) return [child(node, 'left'), child(node, 'right')];
  const method = joinMethod(node);
  if (method === 'join') return joinedParts(node as TsNode);
  const object = child(node, 'callee')?.['object'];
  return method === 'concat' && isText(object, resolver, scope)
    ? [object, ...list(node, 'arguments')]
    : undefined;
}

/** A query's pieces, taken apart through every bracket, `+`, `+=`, join call and template. */
export function pieces(
  node: unknown,
  resolver: Resolver,
  scope: Scope,
  out: Piece[] = [],
): Piece[] {
  try {
    out.push({ texts: resolver.texts(node, scope, new Map()) });
    return out;
  } catch {
    // Taken apart below; what cannot be is an unknown piece.
  }
  if (isNode(node) && WRAPS.has(node.type)) return pieces(node['expression'], resolver, scope, out);
  const parts = operands(node, resolver, scope);
  if (parts !== undefined) {
    for (const part of parts) pieces(part, resolver, scope, out);
    return out;
  }
  if (isNode(node) && node.type === 'ArrayExpression') {
    for (const [i, element] of list(node, 'elements').entries()) {
      if (i > 0) out.push({ texts: [' '] });
      if (isStatement(element, resolver, scope)) out.push({ unknown: { element } });
      else pieces(element, resolver, scope, out);
    }
    return out;
  }
  const quasis = isNode(node) && node.type === 'TemplateLiteral' ? list(node, 'quasis') : [];
  const cooked = quasis.map((quasi) => text(child(quasi, 'value'), 'cooked'));
  if (quasis.length === 0 || cooked.some((each) => each === undefined)) {
    out.push({ unknown: node });
    return out;
  }
  for (const [i, expression] of list(node, 'expressions').entries()) {
    out.push({ texts: [cooked[i] ?? ''] });
    pieces(expression, resolver, scope, out);
  }
  out.push({ texts: [cooked.at(-1) ?? ''] });
  return out;
}

/** Adjacent known pieces joined into one, with every text it can take (`many` past MOST_TEXTS). */
export function joinKnown(all: readonly Piece[]): Piece[] {
  const out: Piece[] = [];
  for (const piece of all) {
    const last = out.at(-1);
    if (!isKnown(piece) || last === undefined || !isKnown(last)) {
      out.push(piece);
      continue;
    }
    const texts = last.texts.flatMap((head) => piece.texts.map((each) => head + each));
    const many = last.many === true || texts.length > MOST_TEXTS;
    out[out.length - 1] = { texts: many ? [...last.texts, ...piece.texts] : texts, many };
  }
  return out;
}

/**
 * Every text a query can take with each unknown piece an identifier glued to
 * its neighbours (`<mark><n>`) or nothing; undefined past MOST_HOLES or
 * MOST_SKETCHES.
 */
function sketches(all: readonly Piece[], mark: string): string[] | undefined {
  if (all.filter((piece) => !isKnown(piece)).length > MOST_HOLES) return undefined;
  let out = [''];
  for (const [i, piece] of all.entries()) {
    const texts = isKnown(piece) ? piece.texts : [`${mark}${i}`, ''];
    out = out.flatMap((head) => texts.map((each) => head + each));
    if (out.length > MOST_SKETCHES) return undefined;
  }
  return out;
}

/**
 * Why a query with an unknown piece can read record_links: `query` when a
 * known text names the table beside a SQL word or after an unknown piece, or
 * when it has a SQL word and too many texts to read; `table` when it has a
 * SQL word and some choice for its unknown pieces puts one in a table's name,
 * or too many choices to try. Undefined when its known text gives neither a
 * read's keyword nor its table where an unknown piece could complete it.
 */
export function partlyKnown(
  all: readonly Piece[],
  tableUnknown: (sql: string, mark: string) => boolean,
  placed: boolean,
): 'query' | 'table' | undefined {
  const known = all.flatMap((piece) => (isKnown(piece) ? piece.texts : []));
  const word = known.some((each) => SQL_WORD.test(each));
  const first = all.findIndex((piece) => !isKnown(piece));
  const named = all.flatMap((piece, i) =>
    isKnown(piece) && piece.texts.some((each) => NAMES_TABLE.test(each)) ? [i] : [],
  );
  if (named.length > 0 && (word || named.some((i) => first !== -1 && i > first))) return 'query';
  if (!word || !placed) return undefined;
  if (all.some((piece) => isKnown(piece) && piece.many === true)) return 'query';
  let mark = '__part';
  while (known.some((each) => each.includes(mark))) mark += 'x';
  const drafts = sketches(all, mark);
  if (drafts === undefined || drafts.some((each) => tableUnknown(each, mark))) return 'table';
  // Every unknown piece an identifier: a sketch the parser cannot read is scanned.
  const everyName = sketches(
    all.map((piece, i) => (isKnown(piece) ? piece : { texts: [`${mark}${i}`] })),
    mark,
  );
  return everyName?.some((each) => tableAfterWord(each, mark)) === true ? 'table' : undefined;
}
