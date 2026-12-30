// SPDX-License-Identifier: AGPL-3.0-only
//
// The finish of a reference's upload (#4004): the parts are whole, the store joins them, the
// object has the declared size and type, and the file waits to be checked. Nothing is scanned
// here; the scanner takes it from `file_scans`.
//
// A finish can lose its answer after the store joined the parts: the row still says `pending` and
// the store no longer knows the upload. So where the upload is unknown the object itself is asked
// for. There with the declared size, the finish goes on from it; not there, the file is uploaded
// again; and while the store says neither, nothing is decided and the finish can be tried again.

import { refuseCommand, type CommandRefusal } from '../register.ts';
import type { TenantQuery } from '../tenancy/database.ts';
import type { ObjectTransfers, StoredPart, TransferRefusal } from '../review/storage.ts';
import { admitCompleted } from '../review/upload-contract.ts';
import { lockOwnedReference, type ReferenceJudge, type ReferenceRow } from './references.ts';
import { referenceStoreRefused, referenceUploadGone } from './reference-refusals.ts';
import { referenceAsset } from './reference-uploads.ts';
import type { ReferenceRefusal } from './reference-types.ts';

/** The state an upload stands in once it is whole, whoever asks and however often. */
export type ReferenceFinished =
  | { readonly referenceId: string; readonly status: 'waiting' | 'ready' }
  | {
      readonly referenceId: string;
      readonly status: 'refused';
      readonly refusal: ReferenceRefusal | null;
    };

const uploadAgain = (code: 'UPLOAD_MISMATCH' | 'TYPE_MISMATCH'): CommandRefusal =>
  refuseCommand(code, [], ['Remove this pending reference and upload the file again.']);

const partCount = (row: ReferenceRow): number =>
  Math.ceil(Number(row.declared_bytes) / row.part_bytes);

/**
 * Whether every part has the size its declaration gives it. A signed link names a part and no
 * length, so a far larger one could have been sent; it is never joined.
 */
const asDeclared = (row: ReferenceRow, parts: readonly StoredPart[]): boolean =>
  parts.every(
    (part) =>
      part.byteCount ===
      Math.min(row.part_bytes, Number(row.declared_bytes) - (part.partNumber - 1) * row.part_bytes),
  );

/** The joined object's size, or why there is none: a refusal, or that the store lost the upload. */
type Joined = { readonly byteCount: number; readonly digest: string | null };

/** The object as it lies under the reference's key: from a finish whose answer was lost. */
async function lying(row: ReferenceRow, store: ObjectTransfers): Promise<Joined | CommandRefusal> {
  const found = await store.head(row.object_key);
  if ('refused' in found) return referenceStoreRefused();
  return 'absent' in found ? referenceUploadGone() : { byteCount: found.byteCount, digest: null };
}

const orLying = async (
  answer: TransferRefusal,
  row: ReferenceRow,
  store: ObjectTransfers,
): Promise<Joined | CommandRefusal> =>
  answer.refused === 'UPLOAD_UNKNOWN' ? await lying(row, store) : referenceStoreRefused();

async function joined(row: ReferenceRow, store: ObjectTransfers): Promise<Joined | CommandRefusal> {
  if (row.upload_id === null) return referenceStoreRefused();
  const parts = await store.listParts(row.object_key, row.upload_id);
  if ('refused' in parts) return await orLying(parts, row, store);
  const sorted = parts.toSorted((a, b) => a.partNumber - b.partNumber);
  if (
    sorted.length !== partCount(row) ||
    sorted.some((part, index) => part.partNumber !== index + 1)
  )
    return refuseCommand('UPLOAD_INCOMPLETE', [], ['Upload every part before completing.']);
  if (!asDeclared(row, sorted)) {
    const aborted = await store.abort(row.object_key, row.upload_id);
    return typeof aborted === 'boolean' ? uploadAgain('UPLOAD_MISMATCH') : referenceStoreRefused();
  }
  const completed = await store.complete(
    row.object_key,
    row.upload_id,
    sorted.map((part) => part.partNumber),
  );
  return 'refused' in completed ? await orLying(completed, row, store) : completed;
}

/**
 * Why the joined object is not the declared file, by its size, its digest where the store knows
 * one, and its first bytes. It is removed then, as it can never be anything else.
 */
async function unlikeDeclared(
  row: ReferenceRow,
  store: ObjectTransfers,
  object: Joined,
): Promise<CommandRefusal | undefined> {
  const byteCount = Number(row.declared_bytes);
  const same =
    object.byteCount === byteCount &&
    (object.digest === null || object.digest === row.declared_digest);
  const type = row.declared_type;
  if (same) {
    const declared = referenceAsset({
      originalName: '',
      type,
      byteCount,
      digest: row.declared_digest,
    });
    const { verdict } = await admitCompleted(store, row.object_key, declared);
    if (verdict !== 'refused') return undefined;
  }
  return (await store.remove(row.object_key)) === true
    ? uploadAgain(same ? 'TYPE_MISMATCH' : 'UPLOAD_MISMATCH')
    : referenceStoreRefused();
}

export async function completeReferenceUpload(
  tx: TenantQuery,
  referenceId: string,
  personId: string,
  store: ObjectTransfers,
  judge: ReferenceJudge,
): Promise<ReferenceFinished | CommandRefusal> {
  const row = await lockOwnedReference(tx, referenceId, personId);
  if ('refused' in row) return row;
  const denied = await judge(row.client_id);
  if (denied !== undefined) return denied;
  if (row.status === 'removing')
    return refuseCommand('UPLOAD_NOT_OPEN', [], ['This reference is being removed.']);
  if (row.status === 'refused') return { referenceId, status: 'refused', refusal: row.refusal };
  if (row.status !== 'pending') return { referenceId, status: row.status };
  try {
    const object = await joined(row, store);
    if ('refused' in object) return object;
    const failed = await unlikeDeclared(row, store, object);
    if (failed !== undefined) return failed;
  } catch {
    return referenceStoreRefused();
  }
  await tx.query(
    `update public.client_references set status = 'waiting', updated_at = clock_timestamp()
      where business_id = $1 and id = $2`,
    [tx.businessId, referenceId],
  );
  return { referenceId, status: 'waiting' };
}
