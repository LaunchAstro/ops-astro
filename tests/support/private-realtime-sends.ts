// SPDX-License-Identifier: AGPL-3.0-only

import { loadModule, parseSync, scanSync, type ScanToken } from 'libpg-query';

await loadModule();

type Tree = Readonly<Record<string, unknown>>;
const isTree = (value: unknown): value is Tree =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

function nodes(tree: unknown, kind: string): Tree[] {
  if (Array.isArray(tree)) return tree.flatMap((item) => nodes(item, kind));
  if (!isTree(tree)) return [];
  const found = tree[kind];
  return [
    ...(isTree(found) ? [found] : []),
    ...Object.values(tree).flatMap((item) => nodes(item, kind)),
  ];
}

// libpg-query's tokenName table omits UIDENT and USCONST. Obtain identities
// from the loaded PostgreSQL lexer itself, rather than its incomplete labels.
function tokenType(example: string): number {
  const tokens = scanSync(example).tokens;
  if (tokens.length !== 1 || tokens[0] === undefined) throw new Error('Expected one lexer token');
  return tokens[0].tokenType;
}

const identifierTypes = new Set([tokenType('identifier'), tokenType('U&"identifier"')]);
const stringTypes = new Set([tokenType("'text'"), tokenType("U&'text'")]);
const commentTypes = new Set([tokenType('-- comment'), tokenType('/* comment */')]);
const unicodeEscape = tokenType('uescape');
const unicodeIdentifier = tokenType('U&"identifier"');
const languageKeyword = tokenType('language');
const dot = tokenType('.');
const openParen = tokenType('(');
const closeParen = tokenType(')');

/** Include the optional UESCAPE clause when handing a token to the parser. */
function afterEscape(tokens: readonly ScanToken[], start: number): number {
  return tokens[start + 1]?.tokenType === unicodeEscape ? start + 3 : start + 1;
}

function text(tokens: readonly ScanToken[], start: number, end: number): string {
  // token.text is UTF-8 decoded by libpg-query. start/end are byte offsets,
  // unsuitable for JavaScript string slicing. A token retains continued strings.
  return tokens
    .slice(start, end)
    .map((token) => token.text)
    .join(' ');
}

function calls(sql: string): Tree[] {
  return nodes(parseSync(`select ${sql}`), 'FuncCall');
}

function isRealtimeSend(call: Tree | undefined): boolean {
  const name = nodes(call?.['funcname'], 'String').map((part) => part['sval']);
  return (
    (name.length === 1 && name[0] === 'send') ||
    (name.length === 2 && name[0] === 'realtime' && name[1] === 'send')
  );
}

function isPrivate(call: Tree): boolean {
  const args = call['args'];
  if (!Array.isArray(args) || args.length !== 4) return false;
  const fourth: unknown = args[3];
  if (!isTree(fourth) || !isTree(fourth['A_Const'])) return false;
  const value = fourth['A_Const']['boolval'];
  return isTree(value) && value['boolval'] === true;
}

function callOpening(tokens: readonly ScanToken[], start: number): number | undefined {
  const first = tokens[start];
  if (first === undefined || !identifierTypes.has(first.tokenType)) return undefined;
  const separator = afterEscape(tokens, start);
  // An unqualified send may resolve through the session or function search_path.
  // Do not mistake the final name in other.send for an unqualified call.
  if (tokens[separator]?.tokenType === openParen && tokens[start - 1]?.tokenType !== dot) {
    return isRealtimeSend(calls(`${text(tokens, start, separator)}()`)[0]) ? separator : undefined;
  }
  if (tokens[separator]?.tokenType !== dot) return undefined;
  const second = tokens[separator + 1];
  if (second === undefined || !identifierTypes.has(second.tokenType)) return undefined;
  const opening = afterEscape(tokens, separator + 1);
  if (tokens[opening]?.tokenType !== openParen) return undefined;
  return isRealtimeSend(calls(`${text(tokens, start, opening)}()`)[0]) ? opening : undefined;
}

function afterCall(tokens: readonly ScanToken[], opening: number): number {
  let depth = 0;
  for (let index = opening; index < tokens.length; index++) {
    const type = tokens[index]?.tokenType;
    if (type === openParen) depth++;
    if (type === closeParen && --depth === 0) return index + 1;
  }
  throw new Error('Unclosed Realtime send call');
}

function literalBody(tokens: readonly ScanToken[], start: number): string {
  const expression = text(tokens, start, afterEscape(tokens, start));
  const value = nodes(parseSync(`select ${expression}`), 'A_Const')[0]?.['sval'];
  if (!isTree(value) || typeof value['sval'] !== 'string') throw new Error('Expected SQL string');
  return value['sval'];
}

function bodyTokens(body: string): ScanToken[] {
  try {
    return scanSync(body).tokens;
  } catch {
    // Ordinary data literals need not lex as SQL. Complete executable SQL
    // and PL/pgSQL bodies must do so; malformed outer SQL is never swallowed.
    return [];
  }
}

function assertNoStoredSettings(value: string, storeReadsReviewed: boolean): void {
  // Array input removes backslash escapes and accepts quoted elements. Check
  // before lexing: an array or a dynamic fragment need not itself be SQL.
  const normalised = value.toLowerCase().replaceAll(/[\\"]/gu, '');
  if (normalised.includes('standard_conforming_strings')) {
    throw new Error('Realtime guard forbids references to standard_conforming_strings');
  }
  if (
    !storeReadsReviewed &&
    ['pg_db_role_setting', 'pg_settings', 'proconfig', 'setconfig'].some((name) =>
      normalised.includes(name),
    )
  ) {
    throw new Error('Realtime guard forbids direct setting storage references');
  }
}

function assertSupportedEnvironment(
  tokens: readonly ScanToken[],
  storeReadsReviewed: boolean,
): void {
  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index];
    if (token === undefined) continue;
    let name = token.text;
    if (stringTypes.has(token.tokenType)) name = literalBody(tokens, index);
    else if (token.tokenType === unicodeIdentifier || token.text.startsWith('"')) {
      const reference = parseSync(`select ${text(tokens, index, afterEscape(tokens, index))}`);
      const decoded = nodes(reference, 'String')[0]?.['sval'];
      if (typeof decoded === 'string') name = decoded;
    }
    // Refuse even resets and explicit "on": a file cannot establish the
    // string environment inherited by another migration or dynamic command.
    assertNoStoredSettings(name, storeReadsReviewed);
    if (token.tokenType !== languageKeyword) continue;
    const declaration = text(tokens, index + 1, afterEscape(tokens, index + 1));
    const tree = parseSync(`create function f() returns void language ${declaration} as ''`);
    const language = nodes(tree, 'DefElem').find((option) => option['defname'] === 'language');
    const value = nodes(language?.['arg'], 'String')[0]?.['sval'];
    if (value !== 'sql' && value !== 'plpgsql') {
      throw new Error(
        'Unsupported executable language: Realtime guard allows only sql and plpgsql',
      );
    }
  }
}

function inspect(input: readonly ScanToken[], storeReadsReviewed: boolean): string[] {
  const tokens = input.filter((token) => !commentTypes.has(token.tokenType));
  // LANGUAGE may follow AS. Reject an unsupported declaration before a body
  // that cannot lex as SQL can be mistaken for an ordinary data literal.
  assertSupportedEnvironment(tokens, storeReadsReviewed);
  const failures: string[] = [];
  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index];
    if (token === undefined) continue;
    if (stringTypes.has(token.tokenType)) {
      failures.push(...inspect(bodyTokens(literalBody(tokens, index)), storeReadsReviewed));
    }
    const opening = callOpening(tokens, index);
    if (opening === undefined) continue;
    const expression = text(tokens, index, afterCall(tokens, opening));
    const call = calls(expression)[0];
    if (call === undefined) throw new Error('Expected Realtime send call');
    if (!isPrivate(call)) failures.push(expression);
  }
  return failures;
}

/**
 * Check migration calls, including SQL/PL/pgSQL bodies and literal dynamic SQL.
 * PostgreSQL decodes names and strings and decides the fourth argument's kind.
 * Unqualified send calls and SQL-like data literals are conservatively checked.
 * Migrations must retain default string rules: references to
 * standard_conforming_strings and LANGUAGE other than sql/plpgsql throw,
 * including in decoded literals. Direct setting stores (pg_db_role_setting,
 * pg_settings, proconfig and setconfig) are refused, including reads and
 * non-SQL string fragments. These conservative text checks ignore case,
 * backslashes and double quotes. Computed names, OID-based access, hex-decoded
 * SQL and SQL obtained at runtime remain a separate review responsibility.
 * storeReadsReviewed lifts only the setting-store refusal, for a file a person
 * has read and found to only read those stores; every other check still runs.
 */
export function nonPrivateRealtimeSends(sql: string, storeReadsReviewed = false): string[] {
  return inspect(scanSync(sql).tokens, storeReadsReviewed);
}
