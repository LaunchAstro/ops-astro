// SPDX-License-Identifier: AGPL-3.0-only
//
// S0-5 readiness proof's row digest: each public table's rows as one digest, and the tables
// two digests disagree on, the act's bookkeeping aside. Moved whole from
// `s0-5-readiness.test.ts` for the line cap.

/** The owner's connection, read past row security. */
type Admin = <T>(sql: string, params?: unknown[]) => Promise<T[]>;

/** Written for every call as the record of the act, never a record kind of its own. */
const BOOKKEEPING: ReadonlySet<string> = new Set([
  'audit_events',
  'operations',
  'authentication_attempts',
]);

/** Each public table's rows as one digest, read past row security on the owner's connection. */
export async function digest(admin: Admin): Promise<ReadonlyMap<string, string>> {
  const tables = await admin<{ name: string }>(
    `select c.relname as name from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and c.relkind in ('r', 'p') order by 1`,
  );
  const union = tables
    .map(
      ({ name }) =>
        `select '${name}' as name, md5(coalesce(string_agg(t::text, '|' order by t::text), '')) as digest from public.${name} t`,
    )
    .join(' union all ');
  const rows = await admin<{ name: string; digest: string }>(union);
  return new Map(rows.map((row) => [row.name, row.digest]));
}

/** The tables whose rows changed between two digests, the act's bookkeeping aside. */
export function changed(
  before: ReadonlyMap<string, string>,
  after: ReadonlyMap<string, string>,
): string[] {
  return [...after.keys()].filter(
    (table) => !BOOKKEEPING.has(table) && after.get(table) !== before.get(table),
  );
}
