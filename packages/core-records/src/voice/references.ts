// SPDX-License-Identifier: AGPL-3.0-only
import { randomUUID } from 'node:crypto';
import { refuseCommand, type CommandRefusal } from '../register.ts';
import type { UploadCharge } from '../review/media-quota.ts';
import type { TenantQuery } from '../tenancy/database.ts';
import { clientOf } from './voice-records.ts';
import { referenceArchived, referenceMissing } from './reference-refusals.ts';
import type { ReferenceDeclaration, ReferenceNote, ReferenceSummary } from './reference-types.ts';

export interface ReferenceOwner {
  readonly personId: string;
  readonly actorId: string;
}

export interface ReferenceRow {
  readonly id: string;
  readonly client_id: string;
  readonly uploaded_by_person_id: string;
  readonly uploaded_by_actor_id: string;
  readonly original_name: string;
  readonly declared_type: string;
  readonly declared_bytes: string;
  readonly declared_digest: string;
  readonly object_key: string;
  readonly upload_id: string | null;
  readonly part_bytes: number;
  readonly kind: ReferenceSummary['kind'];
  readonly direction: ReferenceSummary['direction'];
  readonly current_fit: ReferenceSummary['currentFit'];
  readonly likes: string;
  readonly dislikes: string;
  readonly desired_changes: string;
  readonly status: 'pending' | 'ready' | 'removing';
  readonly created_at: Date;
  readonly updated_at: Date;
}

export type ReferenceJudge = (clientId: string) => Promise<CommandRefusal | undefined>;

export async function lockReferenceClient(
  tx: TenantQuery,
  clientId: string,
): Promise<CommandRefusal | undefined> {
  const client = await clientOf(tx, clientId, true);
  return client === undefined
    ? referenceMissing()
    : client.archived
      ? referenceArchived()
      : undefined;
}

/** Client first, then reference: submission and all reference writes share this order. */
export async function lockOwnedReference(
  tx: TenantQuery,
  referenceId: string,
  personId: string,
): Promise<ReferenceRow | CommandRefusal> {
  const [named] = await tx.query<{ readonly client_id: string }>(
    `select client_id from public.client_references
      where business_id = $1 and id = $2 and uploaded_by_person_id = $3`,
    [tx.businessId, referenceId, personId],
  );
  if (named === undefined) return referenceMissing();
  const denied = await lockReferenceClient(tx, named.client_id);
  if (denied !== undefined) return denied;
  const [row] = await tx.query<ReferenceRow>(
    `select * from public.client_references
      where business_id = $1 and id = $2 and uploaded_by_person_id = $3 for update`,
    [tx.businessId, referenceId, personId],
  );
  return row ?? referenceMissing();
}

export async function insertReference(
  tx: TenantQuery,
  clientId: string,
  owner: ReferenceOwner,
  declared: ReferenceDeclaration,
  partBytes: number,
): Promise<{ readonly referenceId: string; readonly key: string }> {
  const referenceId = randomUUID();
  const objectId = randomUUID();
  const key = [tx.businessId, clientId, referenceId, objectId].join('/');
  await tx.query(
    `insert into public.client_references
      (business_id, id, client_id, uploaded_by_person_id, uploaded_by_actor_id, original_name,
       declared_type, declared_bytes, declared_digest, object_id, object_key, part_bytes)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
    [
      tx.businessId,
      referenceId,
      clientId,
      owner.personId,
      owner.actorId,
      declared.originalName,
      declared.type,
      declared.byteCount,
      declared.digest,
      objectId,
      key,
      partBytes,
    ],
  );
  return { referenceId, key };
}

/**
 * A removed reference's row deleted, and the charge its start still counts for. Whoever deletes a
 * reference keeps the charge in the same transaction, or its start would be given back.
 */
export async function deleteReference(tx: TenantQuery, row: ReferenceRow): Promise<UploadCharge> {
  await tx.query('delete from public.client_references where business_id = $1 and id = $2', [
    tx.businessId,
    row.id,
  ]);
  return {
    actor_id: row.uploaded_by_actor_id,
    person_id: row.uploaded_by_person_id,
    declared_bytes: Number(row.declared_bytes),
    created_at: row.created_at.toISOString(),
  };
}

const NOTE_COLUMNS = {
  kind: 'kind',
  direction: 'direction',
  currentFit: 'current_fit',
  likes: 'likes',
  dislikes: 'dislikes',
  desiredChanges: 'desired_changes',
} as const;

export async function annotateReference(
  tx: TenantQuery,
  referenceId: string,
  personId: string,
  note: ReferenceNote,
  judge: ReferenceJudge,
): Promise<{ readonly changed: boolean } | CommandRefusal> {
  const row = await lockOwnedReference(tx, referenceId, personId);
  if ('refused' in row) return row;
  const denied = await judge(row.client_id);
  if (denied !== undefined) return denied;
  const column = NOTE_COLUMNS[note.field];
  if (row[column] === note.value) return { changed: false };
  await tx.query(
    `update public.client_references set ${column} = $4, updated_at = clock_timestamp()
      where business_id = $1 and id = $2 and uploaded_by_person_id = $3`,
    [tx.businessId, referenceId, personId, note.value],
  );
  return { changed: true };
}

/** The submitter learns only its own pending ids, never another person's id or count. */
export async function pendingReferenceRefusal(
  tx: TenantQuery,
  clientId: string,
  actorId: string,
): Promise<CommandRefusal | undefined> {
  const rows = await tx.query<{ readonly id: string | null }>(
    `select case when uploaded_by_actor_id = $3 then id end as id from public.client_references
      where business_id = $1 and client_id = $2
        and status = 'pending' order by created_at, id limit 1`,
    [tx.businessId, clientId, actorId],
  );
  return rows[0] === undefined
    ? undefined
    : refuseCommand('REFERENCES_PENDING', rows[0].id === null ? [] : [rows[0].id], [
        'Finish or remove the pending reference before submitting.',
      ]);
}

/** Owner-only record read for the later list command and the upload proofs. */
export async function readOwnedReferences(
  tx: TenantQuery,
  clientId: string,
  personId: string,
): Promise<readonly ReferenceSummary[]> {
  const rows = await tx.query<ReferenceRow>(
    `select * from public.client_references
      where business_id = $1 and client_id = $2 and uploaded_by_person_id = $3
      order by created_at, id`,
    [tx.businessId, clientId, personId],
  );
  return rows.map((row) => ({
    referenceId: row.id,
    clientId: row.client_id,
    originalName: row.original_name,
    type: row.declared_type,
    byteCount: Number(row.declared_bytes),
    digest: row.declared_digest,
    status: row.status,
    uploadedBy: row.uploaded_by_person_id,
    kind: row.kind,
    direction: row.direction,
    currentFit: row.current_fit,
    likes: row.likes,
    dislikes: row.dislikes,
    desiredChanges: row.desired_changes,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  }));
}
