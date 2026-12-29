// SPDX-License-Identifier: AGPL-3.0-only
//
// Every table the migrations make, read from their own text. D06 compares the tables a query on the
// database finds, and a query that finds too few would pass in silence: a table missing before the
// refusal and after it is equal to itself. So what was compared is held against this list.

import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const MIGRATIONS = fileURLToPath(new URL('../../migrations/', import.meta.url));
const MADE_OR_DROPPED =
  /\b(create|drop)\s+(?:(?:global|local|temp|temporary|unlogged|foreign)\s+)*table\s+(?:if\s+(?:not\s+)?exists\s+)?(\S+)/giu;
const NAMED = /^(public|ops)\.([a-z_][a-z0-9_]*)[(;]?$/u;

/** The tables these migrations leave, in order: `records` for one in `public`, `ops.slots` for one in `ops`. */
export function tablesMade(texts: readonly string[]): readonly string[] {
  const made = new Set<string>();
  for (const text of texts) {
    for (const [words, act, target] of text.replaceAll(/--.*$/gmu, '').matchAll(MADE_OR_DROPPED)) {
      const [, schema, name] = NAMED.exec(target ?? '') ?? [];
      if (schema === undefined || name === undefined)
        throw new Error(`D06 can't tell which table a migration means: ${words}`);
      const table = schema === 'public' ? name : `${schema}.${name}`;
      if (act?.toLowerCase() === 'create') made.add(table);
      else made.delete(table);
    }
  }
  return [...made].toSorted();
}

/** The tables of this repository's migrations. */
export const installedTables = (): readonly string[] =>
  tablesMade(
    readdirSync(MIGRATIONS)
      .filter((file) => file.endsWith('.sql'))
      .toSorted()
      .map((file) => readFileSync(MIGRATIONS + file, 'utf8')),
  );

/** Throws, by name, when a table the migrations make was not compared and is no log of refusals. */
export function everyTableCompared(compared: readonly string[], logs: readonly string[]): void {
  const missing = installedTables().filter(
    (table) => !compared.includes(table) && !logs.includes(table),
  );
  if (missing.length > 0) throw new Error(`D06 does not look at: ${missing.join(', ')}`);
}
