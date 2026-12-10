// SPDX-License-Identifier: AGPL-3.0-only
//
// I06 and M02, the copy rows: which whole own row each table's copy case
// re-sends, the statement that re-sends it, and why a copy row is not the one
// an expectation was written for. Split from `restricted-calls-callers.ts`,
// which re-exports them, so each stays under the per-file cap. Nothing here
// asserts.

import type { AdminConnection } from '../../packages/core-records/src/tenancy/database.ts';
import { type CatalogueTable } from './restricted-calls-catalogue.ts';
import { INSERT_COLUMNS } from './restricted-calls-mandates.ts';

/**
 * Which own row a table's copy case re-sends, where any row would not do.
 * A version re-sent into a terminal lineage is refused by 0040 (T3a), which
 * is that migration's rule and not this suite's question, so the copy is a
 * version on a live lineage. A step re-sent with a record stored is refused
 * by 20261003001115's own-task check before the tenancy check, so the copy is
 * a step with no record; the key is read from the JSON, so a prefix before
 * that migration, without the column, runs the same text. A client re-sent
 * fires the trigger that makes its client record (20261208100000), so the
 * copy is a client with no record stored, which every prefix's seed client is.
 */
const OWN_ROW_FILTERS: Readonly<Record<string, string>> = {
  'public.clients': `and not exists (select 1 from public.records r
                                     where r.business_id = t.business_id and r.id = t.id)`,
  'public.proposal_versions': `and exists (select 1 from public.proposal_lineages l
                                   where l.business_id = t.business_id and l.id = t.lineage_id
                                     and l.state = 'live')`,
  'public.planned_steps': `order by row_to_json(t)->>'plan_record_id' nulls first`,
};

/**
 * Why a copy row is not the one the expectation was written for, if it is not.
 * The planned_steps copy expects row security's answer only for a step with no
 * record stored; this says so plainly rather than as `expected rls`.
 */
export function copyRowFinding(table: CatalogueTable, row: string): string | undefined {
  if (table.qualified !== 'public.planned_steps') return undefined;
  const stored = (JSON.parse(row) as { plan_record_id?: string | null }).plan_record_id;
  return stored === undefined || stored === null
    ? undefined
    : `the copy re-sends a step with plan_record_id ${stored}; it must have none stored`;
}

/**
 * A whole row of the own business, re-sent as it stands. Unlike the bare
 * insert it satisfies every column constraint, so what refuses it from another
 * tenant is the tenancy check (or a before-row trigger, `BEFORE_ROW_REFUSALS`
 * in `restricted-calls-callers.ts`), never a missing value.
 * A table inserted into by column (MP-14-10a) is re-sent in its granted columns,
 * unless `whole`: the owner putting a row back exactly.
 */
export const copyStatement = (table: CatalogueTable, whole = false): string => {
  const columns = whole ? '*' : (INSERT_COLUMNS[table.qualified]?.join(', ') ?? '*');
  return `insert into ${table.qualified}${columns === '*' ? '' : ` (${columns})`}
     select ${columns} from json_populate_record(null::${table.qualified}, $1::text::json)
     returning 1`;
};

export async function ownRowJson(
  admin: AdminConnection,
  table: CatalogueTable,
  business: string,
): Promise<string | undefined> {
  const rows = await admin.execute<{ j: string }>(
    `select row_to_json(t)::text as j from ${table.qualified} t where business_id = $1
       ${OWN_ROW_FILTERS[table.qualified] ?? ''} limit 1`,
    [business],
  );
  return rows[0]?.j;
}
