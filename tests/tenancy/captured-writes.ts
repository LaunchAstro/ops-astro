// SPDX-License-Identifier: AGPL-3.0-only
//
// Whether a captured statement writes a table, for runtime-statements.test.ts
// (#2705). The statement is read with Postgres's own parser (libpg-query),
// not matched as text: every INSERT and UPDATE in its tree, a `with`'s
// included, names its target as Postgres resolves it, so a name that runs on
// (`records$shadow`, a no-break space inside it), a table used as a schema
// (`records .shadow`) and a write held in a string are all other things.
// A statement that does not parse writes nothing.

import { loadModule, parseSync } from 'libpg-query';

await loadModule();

/** The verb of a write. */
export type Verb = 'insert' | 'update';

/** The statement kinds that write, by verb. */
const KINDS: Readonly<Record<string, Verb>> = { InsertStmt: 'insert', UpdateStmt: 'update' };

type Tree = Readonly<Record<string, unknown>>;
const isTree = (value: unknown): value is Tree =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** A write's target as the parser gives it. */
interface Target {
  readonly verb: Verb;
  readonly catalog: unknown;
  readonly schema: unknown;
  readonly name: unknown;
}

/** Every INSERT and UPDATE target anywhere in a parse tree. */
function targets(tree: unknown, out: Target[] = []): Target[] {
  if (Array.isArray(tree)) {
    for (const item of tree) targets(item, out);
  } else if (isTree(tree)) {
    for (const [kind, verb] of Object.entries(KINDS)) {
      const write = tree[kind];
      const relation = isTree(write) ? write['relation'] : undefined;
      if (isTree(relation)) {
        out.push({
          verb,
          catalog: relation['catalogname'],
          schema: relation['schemaname'],
          name: relation['relname'],
        });
      }
    }
    for (const value of Object.values(tree)) targets(value, out);
  }
  return out;
}

/** Whether `sql` writes `table` with `verb`, named with or without the `public` schema. */
export function writes(sql: string, verb: Verb, table: string): boolean {
  let tree: unknown;
  try {
    tree = parseSync(sql);
  } catch {
    return false;
  }
  return targets(tree).some(
    (target) =>
      target.verb === verb &&
      target.name === table &&
      target.catalog === undefined &&
      (target.schema === undefined || target.schema === 'public'),
  );
}
