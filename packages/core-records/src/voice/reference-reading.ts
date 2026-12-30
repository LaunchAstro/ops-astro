// SPDX-License-Identifier: AGPL-3.0-only
import type { TenantQuery } from '../tenancy/database.ts';
import type { CommandRefusal } from '../register.ts';
import { referenceArchived, referenceMissing } from './reference-refusals.ts';
import type { ReferenceRow } from './references.ts';
import type { ReferenceSummary } from './reference-types.ts';

export interface ReferenceReader {
  readonly personId: string;
  readonly ownOnly: boolean;
  readonly allClients: boolean;
  readonly clients: readonly string[];
}

export interface ReadableReference extends ReferenceRow {
  readonly scan_engine: string | null;
  readonly scanned_at: Date | null;
  /** The store's tag of the object that was scanned clean; null for any other file (#4004). */
  readonly seen_tag: string | null;
}

const REACH = `business_id = $1 and ($2::boolean or client_id = any($3::uuid[]))
  and (not $4::boolean or uploaded_by_person_id = $5)`;
const values = (tx: TenantQuery, reader: ReferenceReader) => [
  tx.businessId,
  reader.allClients,
  reader.clients,
  reader.ownOnly,
  reader.personId,
];

export async function referenceClientForReader(
  tx: TenantQuery,
  referenceId: string,
  reader: ReferenceReader,
): Promise<string | undefined> {
  const [row] = await tx.query<{ readonly client_id: string }>(
    `select client_id from public.client_references where ${REACH} and id = $6`,
    [...values(tx, reader), referenceId],
  );
  return row?.client_id;
}

export async function holdReferenceClient(
  tx: TenantQuery,
  clientId: string,
  removing: boolean,
): Promise<CommandRefusal | undefined> {
  const [row] = await tx.query<{ readonly archived_at: Date | null }>(
    `select archived_at from public.clients where business_id = $1 and id = $2
      for ${removing ? 'update' : 'share'}`,
    [tx.businessId, clientId],
  );
  if (row === undefined) return referenceMissing();
  return removing && row.archived_at !== null ? referenceArchived() : undefined;
}

export async function holdReadableReference(
  tx: TenantQuery,
  referenceId: string,
  reader: ReferenceReader,
  removing: boolean,
): Promise<ReadableReference | CommandRefusal> {
  const clientId = await referenceClientForReader(tx, referenceId, reader);
  if (clientId === undefined) return referenceMissing();
  const denied = await holdReferenceClient(tx, clientId, removing);
  if (denied !== undefined) return denied;
  const [row] = await tx.query<ReadableReference>(
    `select client_references.*,
            (select s.seen_tag from public.file_scans s
              where s.business_id = client_references.business_id
                and s.reference_id = client_references.id and s.state = 'clean') as seen_tag
       from public.client_references where ${REACH} and id = $6
        for ${removing ? 'update' : 'share'}`,
    [...values(tx, reader), referenceId],
  );
  return row ?? referenceMissing();
}

/**
 * The store holds another object than the one that was scanned, or none: marked on the scan the
 * first time it is found, and the operator told by one signal in the same transaction. So the
 * alert is raised once for each such object, however often the file is asked for. The signal is
 * its kind alone: it names no file, client or key.
 */
export async function noteStoredFileChanged(tx: TenantQuery, referenceId: string): Promise<void> {
  await tx.query(
    `with found as (
       update public.file_scans set found_changed_at = clock_timestamp()
        where business_id = $1 and reference_id = $2 and found_changed_at is null
       returning 1)
     insert into ops.api_events (kind) select 'stored-file-changed' from found`,
    [tx.businessId, referenceId],
  );
}

/** What a summary carries only for some files, and the row holds as null for the rest. */
type Sometimes = 'copiedFromVoice' | 'refusal' | 'waitingSince';
type ListedRow = Omit<ReferenceSummary, Sometimes> & {
  readonly [Name in Sometimes]: NonNullable<ReferenceSummary[Name]> | null;
};
const listed = ({
  copiedFromVoice,
  refusal,
  waitingSince,
  ...row
}: ListedRow): ReferenceSummary => ({
  ...row,
  ...(copiedFromVoice === null ? {} : { copiedFromVoice }),
  ...(refusal === null ? {} : { refusal }),
  ...(waitingSince === null ? {} : { waitingSince }),
});

/**
 * The references a reader sees: ready ones and their own uploads, and, for a reader who may
 * remove references here (`withRemoving`), every removal still under way, so one that was
 * interrupted can be retried whoever uploaded the file. A removing row is never readable.
 */
export async function listReferences(
  tx: TenantQuery,
  clientId: string,
  reader: ReferenceReader,
  withRemoving = false,
): Promise<readonly ReferenceSummary[]> {
  const rows = await tx.query<ListedRow>(
    `select (select jsonb_build_object('voiceReferenceId', c.voice_source_id,
        'uploadedAt', to_char(c.source_uploaded_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
        'copiedAt', to_char(c.copied_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))
        from public.client_reference_copies c
        where c.business_id = client_references.business_id and c.reference_id = client_references.id
          and c.copied_at is not null) as "copiedFromVoice",
      refusal,
      case when status = 'waiting' then
        (select to_char(s.waiting_since at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
           from public.file_scans s
          where s.business_id = client_references.business_id
            and s.reference_id = client_references.id) end as "waitingSince",
      id as "referenceId", client_id as "clientId", original_name as "originalName",
      declared_type as type, declared_bytes::int as "byteCount", declared_digest as digest,
      status, uploaded_by_person_id as "uploadedBy", kind, direction, current_fit as "currentFit",
      likes, dislikes, desired_changes as "desiredChanges",
      to_char(created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as "createdAt",
      to_char(updated_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as "updatedAt"
     from public.client_references where ${REACH} and client_id = $6
       and (status = 'ready' or uploaded_by_person_id = $5 or ($7 and status = 'removing'))
     order by created_at, id`,
    [...values(tx, reader), clientId, withRemoving],
  );
  return rows.map((row) => listed(row));
}

/**
 * How many of a client's files are still being checked, whoever uploaded them. A reader who did
 * not upload one is told this number and nothing else of it, so ask only for a manager of the client.
 */
export async function countBeingChecked(tx: TenantQuery, clientId: string): Promise<number> {
  const [row] = await tx.query<{ readonly count: number }>(
    `select count(*)::int as count from public.client_references
      where business_id = $1 and client_id = $2 and status = 'waiting'`,
    [tx.businessId, clientId],
  );
  return row?.count ?? 0;
}

export async function countReferences(
  tx: TenantQuery,
  clientId: string,
  reader: ReferenceReader,
): Promise<number> {
  const [row] = await tx.query<{ readonly count: number }>(
    `select count(*)::int as count from public.client_references where ${REACH} and client_id = $6
      and (status = 'ready' or uploaded_by_person_id = $5)`,
    [...values(tx, reader), clientId],
  );
  return row?.count ?? 0;
}
