// SPDX-License-Identifier: AGPL-3.0-only
//
// A record's external identifiers (#2643, CS-12.30, RC-16; migration
// 20261208140000): an outside system's stable id kept on the record as source
// system plus source id. The first is a client's Xero ContactID, pasted by a
// person and saved unverified; nothing here calls Xero.
//
// The client row is the anchor and is locked first, `for update`, as
// `client.archive` and `record.update` lock it, so a set, a clear, an archive
// and an edit of one client never cross. One ContactID maps to one client of a
// business: the check below answers a person in plain words, and the unique
// index `record_external_ids_source_key` holds it. Before the check, a setter
// takes the ContactID's own key (`external-id:<business>:<system>:<id>`), so
// every setter of one ContactID queues and, reading committed rows, the check
// is exact: the index never turns a race into a fault. A clear takes no key;
// a setter reading an uncommitted clear's row is refused, as if it came first.
// The envelope's one retry on the index (`register-store.ts`) stays as a
// second barrier. Change times are the clock's at the write, under the client
// row's lock, so a record's kept changes sort in the order they were made.
//
// Who may reach which client is asked by the caller before this runs and again
// at commit; here an id of another business, of a task or of nothing answers
// alike, NOT_FOUND. A refusal never names the client that holds a ContactID.

import { refuseCommand, type CommandRefusal } from '../register.ts';
import { advisoryLock, type TenantQuery } from '../tenancy/database.ts';
import { clientAnchorOf } from '../clients/client-record-read.ts';

/** The outside systems a record may carry an id from. */
export const EXTERNAL_SYSTEMS = ['xero'] as const;
export type ExternalSystem = (typeof EXTERNAL_SYSTEMS)[number];

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;

/** A Xero ContactID as sent, trimmed and lower-cased, or undefined when it is not a GUID. */
export function xeroContactIdOf(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const id = value.trim().toLowerCase();
  return GUID.test(id) ? id : undefined;
}

export interface ExternalId {
  readonly system: ExternalSystem;
  readonly sourceId: string;
  /** Always false until the Xero connection can read the contact's name (#589). */
  readonly verified: boolean;
  readonly setAt: string;
}

export interface ExternalIdSet {
  readonly recordId: string;
  readonly system: ExternalSystem;
  /** The id to keep, or null to clear it. */
  readonly sourceId: string | null;
  readonly actorId: string;
  readonly operationId: string;
}

export type ExternalIdChanged =
  | {
      readonly ok: true;
      readonly changed: boolean;
      readonly from: string | null;
      readonly to: string | null;
    }
  | { readonly ok: false; readonly refusal: CommandRefusal };

const refusing = (refusal: CommandRefusal): ExternalIdChanged => ({ ok: false, refusal });

const NOT_FOUND = refuseCommand(
  'NOT_FOUND',
  ['recordId'],
  ['Name one client record of this business by its identifier.'],
);

const ARCHIVED = refuseCommand(
  'CLIENT_ARCHIVED',
  ['recordId'],
  [
    'This client is archived, so its record reads and does not change.',
    'Unarchive the client first.',
  ],
);

const TAKEN = refuseCommand(
  'UNIQUE_VALUE_TAKEN',
  ['sourceId'],
  [
    'That Xero contact is already on another client of this business; one Xero contact maps to one client.',
    'Check the ContactID, or clear it on the other client first, unarchiving that client if it is archived.',
  ],
);

async function currentId(
  tx: TenantQuery,
  recordId: string,
  system: ExternalSystem,
): Promise<string | null> {
  const [row] = await tx.query<{ readonly source_id: string }>(
    `select source_id from public.record_external_ids
      where business_id = $1 and record_id = $2::uuid and source_system = $3`,
    [tx.businessId, recordId, system],
  );
  return row?.source_id ?? null;
}

async function heldElsewhere(tx: TenantQuery, set: ExternalIdSet, id: string): Promise<boolean> {
  const rows = await tx.query<{ readonly record_id: string }>(
    `select record_id from public.record_external_ids
      where business_id = $1 and source_system = $2 and source_id = $3 and record_id <> $4::uuid`,
    [tx.businessId, set.system, id, set.recordId],
  );
  return rows.length > 0;
}

async function keep(tx: TenantQuery, set: ExternalIdSet, id: string): Promise<void> {
  await tx.query(
    `insert into public.record_external_ids
       (business_id, record_id, source_system, source_id, set_by_actor_id)
     values ($1, $2::uuid, $3, $4, $5::uuid)
     on conflict (business_id, record_id, source_system) do update
       set source_id = excluded.source_id, verified_at = null,
           set_by_actor_id = excluded.set_by_actor_id, set_at = clock_timestamp()`,
    [tx.businessId, set.recordId, set.system, id, set.actorId],
  );
}

/**
 * Set, replace or clear one record's id in one outside system, with its change
 * kept. Sending the id it holds, or a clear where none is held, changes
 * nothing and keeps no change.
 */
export async function setExternalId(
  tx: TenantQuery,
  set: ExternalIdSet,
): Promise<ExternalIdChanged> {
  const client = await clientAnchorOf(tx, set.recordId, true);
  if (client === undefined) return refusing(NOT_FOUND);
  if (client.archived) return refusing(ARCHIVED);
  const from = await currentId(tx, set.recordId, set.system);
  const to = set.sourceId;
  if (from === to) return { ok: true, changed: false, from, to };
  if (to === null) {
    await tx.query(
      `delete from public.record_external_ids
        where business_id = $1 and record_id = $2::uuid and source_system = $3`,
      [tx.businessId, set.recordId, set.system],
    );
  } else {
    await advisoryLock(tx, `external-id:${tx.businessId.toLowerCase()}:${set.system}:${to}`);
    if (await heldElsewhere(tx, set, to)) return refusing(TAKEN);
    await keep(tx, set, to);
  }
  await tx.query(
    `insert into public.record_external_id_changes
       (business_id, record_id, source_system, old_source_id, new_source_id,
        operation_id, changed_by_actor_id)
     values ($1, $2::uuid, $3, $4, $5, $6::uuid, $7::uuid)`,
    [tx.businessId, set.recordId, set.system, from, to, set.operationId, set.actorId],
  );
  return { ok: true, changed: true, from, to };
}

/** A record's external ids, for a caller whose grants reach it. */
export async function readExternalIds(
  tx: TenantQuery,
  recordId: string,
): Promise<readonly ExternalId[]> {
  const rows = await tx.query<{
    readonly system: ExternalSystem;
    readonly source_id: string;
    readonly verified: boolean;
    readonly set_at: string;
  }>(
    `select source_system as system, source_id, verified_at is not null as verified,
            to_char(set_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') as set_at
       from public.record_external_ids
      where business_id = $1 and record_id = $2::uuid
      order by source_system`,
    [tx.businessId, recordId],
  );
  return rows.map((row) => ({
    system: row.system,
    sourceId: row.source_id,
    verified: row.verified,
    setAt: row.set_at,
  }));
}
