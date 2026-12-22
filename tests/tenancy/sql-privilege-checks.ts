// SPDX-License-Identifier: AGPL-3.0-only
import { isWord, type Token } from './sql-tokens.ts';

const checks: ReadonlyMap<string, RegExp> = new Map([
  ['has_schema_privilege', /^(?:USAGE|CREATE) WITH GRANT OPTION$/iu],
  [
    'has_table_privilege',
    /^(?:SELECT|INSERT|UPDATE|DELETE|TRUNCATE|REFERENCES|TRIGGER|MAINTAIN) WITH GRANT OPTION$/iu,
  ],
  ['has_column_privilege', /^(?:SELECT|INSERT|UPDATE|REFERENCES) WITH GRANT OPTION$/iu],
  ['has_function_privilege', /^EXECUTE WITH GRANT OPTION$/iu],
]);

// Exempt only a standalone final privilege argument in these positional calls.
// Every other literal and the surrounding SQL remain subject to the reader.
export function privilegeArguments(list: readonly Token[]): Set<Token> {
  const found = new Set<Token>();
  for (const [at, fn] of list.entries()) {
    const pattern = fn.kind === 'word' ? checks.get(fn.text) : undefined;
    if (pattern === undefined || list[at + 1]?.kind !== 'other' || list[at + 1]?.text !== '(')
      continue;
    if (
      list[at - 1]?.text === '.' &&
      (!isWord(list[at - 2], 'pg_catalog') || list[at - 3]?.text === '.')
    )
      continue;
    const literal = finalArgument(list, at + 1, fn.text === 'has_column_privilege' ? 3 : 2);
    if (literal?.kind === 'quoted' && pattern.test(literal.text)) found.add(literal);
  }
  return found;
}

function finalArgument(list: readonly Token[], open: number, count: number): Token | undefined {
  let depth = 1;
  let args = 1;
  let last = open + 1;
  for (let at = open + 1; at < list.length; at += 1) {
    const token = list[at];
    if (token?.kind !== 'other') continue;
    if (token.text === '(') depth += 1;
    if (token.text === ')') {
      depth -= 1;
      if (depth === 0)
        return (args === count || args === count + 1) && at === last + 1 ? list[last] : undefined;
    }
    if (depth === 1 && (token.text === '=' || token.text === ':')) return undefined;
    if (depth === 1 && token.text === ',') {
      if (at === last) return undefined;
      args += 1;
      last = at + 1;
    }
  }
  return undefined;
}
