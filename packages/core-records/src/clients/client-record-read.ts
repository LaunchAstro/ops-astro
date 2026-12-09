// SPDX-License-Identifier: AGPL-3.0-only
//
// A client's record read (#2642): the client row and its `client` record,
// locked for a write when asked (`client-record.ts`), and the record in its
// type's layout with each field's format and, where the record shows it, its
// earlier values (`record_field_changes`, newest first). An id of another
// business, of a task or of nothing reads as nothing.

import type { TenantQuery } from '../tenancy/database.ts';
import { formatOf, layoutRank, showsHistory, type FieldFormat } from './client-fields.ts';
import { readExternalIds, type ExternalId } from '../records/external-ids.ts';

/** One earlier change of a field, newest first. */
export interface FieldChangeView {
  readonly from: unknown;
  readonly to: unknown;
  /** The person who made the change, or null for an agent or the system. */
  readonly by: string | null;
  readonly byKind: string;
  readonly at: string;
}

export interface ClientRecordField {
  readonly key: string;
  readonly label: string;
  readonly format: FieldFormat;
  readonly value: unknown;
  readonly history?: readonly FieldChangeView[];
}

export interface ClientRecordView {
  readonly recordId: string;
  readonly name: string;
  readonly revision: number;
  readonly archived: boolean;
  readonly fields: readonly ClientRecordField[];
  /** Outside systems' ids for this client (#2643): its Xero ContactID, unverified. */
  readonly externalIds: readonly ExternalId[];
}

/** How many earlier values a field with history shows. */
export const HISTORY_SHOWN = 10;

export interface ClientAnchor {
  readonly typeId: string;
  readonly name: string;
  readonly archived: boolean;
  readonly noAgentEdits: boolean;
  readonly revision: number;
  readonly data: Readonly<Record<string, unknown>>;
}

/** The client and its record, both locked when `lock`: the client row first, then the record. */
export async function clientAnchorOf(
  tx: TenantQuery,
  recordId: string,
  lock: boolean,
): Promise<ClientAnchor | undefined> {
  const clients = await tx.query<{
    readonly name: string;
    readonly archived: boolean;
    readonly no_agent_edits: boolean;
  }>(
    `select name, archived_at is not null as archived, no_agent_edits from public.clients
      where business_id = $1 and id = $2::uuid ${lock ? 'for update' : ''}`,
    [tx.businessId, recordId],
  );
  const client = clients[0];
  if (client === undefined) return undefined;
  const records = await tx.query<{
    readonly type_id: string;
    readonly revision: string;
    readonly data: Record<string, unknown>;
  }>(
    `select r.record_type_id as type_id, r.revision::text as revision, r.data
       from public.records r
       join public.record_types t on t.business_id = r.business_id and t.id = r.record_type_id
      where r.business_id = $1 and r.id = $2::uuid and t.key = 'client' and r.deleted_at is null
      ${lock ? 'for update of r' : ''}`,
    [tx.businessId, recordId],
  );
  const record = records[0];
  if (record === undefined) return undefined;
  return {
    typeId: record.type_id,
    name: client.name,
    archived: client.archived,
    noAgentEdits: client.no_agent_edits,
    revision: Number(record.revision),
    data: record.data,
  };
}

/**
 * The earlier values of a record's fields `keys`, newest first, at most HISTORY_SHOWN each, from
 * changes up to `revision` only: the revision the caller read the values at. Newest is the
 * highest revision, the order the writes took the record's lock in, never the time each write's
 * transaction began, which two saves can reach in the other order. Also the brand voice answers'
 * history (`questionnaire.get`), whose fields are its question codes.
 */
export async function fieldHistoryOf(
  tx: TenantQuery,
  recordId: string,
  keys: readonly string[],
  revision: number,
  /** Set for a reader outside the team: a change is named only when this actor made it. */
  namedOnly?: string,
): Promise<ReadonlyMap<string, readonly FieldChangeView[]>> {
  if (keys.length === 0) return new Map();
  const rows = await tx.query<{
    readonly field_key: string;
    readonly old_value: unknown;
    readonly new_value: unknown;
    readonly by: string | null;
    readonly by_kind: string;
    readonly at: Date;
  }>(
    `select field_key, old_value, new_value, by, by_kind, at from (
       select f.field_key, f.old_value, f.new_value,
              case when $6::uuid is null or f.actor_id = $6::uuid then p.display_name end as by,
              a.kind as by_kind,
              f.changed_at as at, f.revision,
              row_number() over (partition by f.field_key order by f.revision desc) as n
         from public.record_field_changes f
         left join public.actors a on a.business_id = f.business_id and a.id = f.actor_id
         left join public.people p on p.business_id = a.business_id and p.id = a.person_id
        where f.business_id = $1 and f.record_id = $2::uuid and f.field_key = any($3::text[])
          and f.revision <= $5
     ) h where n <= $4
     order by field_key, revision desc`,
    [tx.businessId, recordId, keys, HISTORY_SHOWN, revision, namedOnly ?? null],
  );
  const by = new Map<string, FieldChangeView[]>();
  for (const row of rows) {
    const list = by.get(row.field_key) ?? [];
    list.push({
      from: row.old_value,
      to: row.new_value,
      by: row.by,
      byKind: row.by_kind,
      at: row.at.toISOString(),
    });
    by.set(row.field_key, list);
  }
  return by;
}

/** A client's record in its type's layout, or undefined for no client record of this business. */
export async function readClientRecord(
  tx: TenantQuery,
  recordId: string,
): Promise<ClientRecordView | undefined> {
  const anchor = await clientAnchorOf(tx, recordId, false);
  if (anchor === undefined) return undefined;
  const defs = await tx.query<{
    readonly key: string;
    readonly label: string;
    readonly value_type: string;
  }>(
    `select key, label, value_type from public.field_defs
      where business_id = $1 and record_type_id = $2 and deactivated_at is null and write_mode <> 'system'`,
    [tx.businessId, anchor.typeId],
  );
  const ordered = defs.toSorted(
    (a, b) =>
      layoutRank(a.key) - layoutRank(b.key) ||
      a.label.localeCompare(b.label) ||
      (a.key < b.key ? -1 : 1),
  );
  const history = await fieldHistoryOf(
    tx,
    recordId,
    ordered.map((def) => def.key).filter((key) => showsHistory(key)),
    // Only changes up to the revision read, so a write committed between the
    // two statements cannot show a newer history than the value (S2650-3).
    anchor.revision,
  );
  const externalIds = await readExternalIds(tx, recordId);
  return {
    recordId,
    name: anchor.name,
    revision: anchor.revision,
    archived: anchor.archived,
    externalIds,
    fields: ordered.map((def) => {
      const field = {
        key: def.key,
        label: def.label,
        format: formatOf(def.key, def.value_type),
        value: anchor.data[def.key] ?? null,
      };
      return showsHistory(def.key)
        ? Object.assign(field, { history: history.get(def.key) ?? [] })
        : field;
    }),
  };
}
