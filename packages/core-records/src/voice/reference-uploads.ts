// SPDX-License-Identifier: AGPL-3.0-only
//
// The start of a reference's upload and the links its parts are sent to. Every way to a link asks
// the switch here (`reference-switch.ts`), so no caller has to remember it: a start, a start asked
// again, a resume, and the import's by the same functions. The finish is `reference-finish.ts`.
import { refuseCommand, type CommandRefusal } from '../register.ts';
import type { TenantQuery } from '../tenancy/database.ts';
import type { ObjectTransfers, SignedTransfer, StoredPart } from '../review/storage.ts';
import { refusalAtStart, type UploadDeclaration } from '../review/upload-contract.ts';
import {
  insertReference,
  lockReferenceClient,
  type ReferenceOwner,
  type ReferenceJudge,
  type ReferenceRow,
} from './references.ts';
import { referenceOverLimit } from './reference-quota.ts';
import {
  referenceStoreRefused as storeRefused,
  referenceUploadGone,
} from './reference-refusals.ts';
import { uploadsClosed } from './reference-switch.ts';
import { MOST_REFERENCE_BYTES, type ReferenceDeclaration } from './reference-types.ts';

/** The store's refusal to list an upload: it no longer knows it, or it did not answer. */
const unlisted = (answer: { readonly refused: string }): CommandRefusal =>
  answer.refused === 'UPLOAD_UNKNOWN' ? referenceUploadGone() : storeRefused();

export interface ReferenceStarted {
  readonly referenceId: string;
  readonly status: 'pending';
  readonly partBytes: number;
  readonly parts: readonly (SignedTransfer & { readonly partNumber: number })[];
}

export const referenceAsset = (declared: ReferenceDeclaration): UploadDeclaration => ({
  ...declared,
  codec: null,
  kind:
    declared.type === 'application/pdf'
      ? 'pdf'
      : declared.type.startsWith('image/')
        ? 'image'
        : 'document',
});

export function referenceAdmission(declared: ReferenceDeclaration): CommandRefusal | undefined {
  const code = refusalAtStart(referenceAsset(declared));
  if (code !== null)
    return refuseCommand(code, [], ['Use a supported reference file type and size.']);
  return declared.byteCount > MOST_REFERENCE_BYTES
    ? refuseCommand(
        'TOO_LARGE_FOR_CLASS',
        ['byteCount'],
        ['Reference files may be at most 25 MiB.'],
      )
    : undefined;
}

/** A whole, refused or going file takes no part any more; it is uploaded anew, under a new key. */
const notPending = (row: ReferenceRow): CommandRefusal | undefined =>
  row.status === 'pending'
    ? undefined
    : refuseCommand('UPLOAD_NOT_OPEN', [], ['This upload is no longer pending.']);

/** Links for a pending upload's parts, once its caller has asked the switch. */
async function signReferenceParts(
  row: Pick<ReferenceRow, 'id' | 'object_key' | 'upload_id' | 'part_bytes' | 'declared_bytes'>,
  store: ObjectTransfers,
): Promise<ReferenceStarted | CommandRefusal> {
  if (row.upload_id === null) return storeRefused();
  const count = Math.ceil(Number(row.declared_bytes) / row.part_bytes);
  if (count > 1024) return storeRefused();
  const parts: (SignedTransfer & { readonly partNumber: number })[] = [];
  for (let partNumber = 1; partNumber <= count; partNumber += 1) {
    // oxlint-disable-next-line no-await-in-loop -- signing is bounded by the declaration's part count
    const signed = await store.signPart(row.object_key, row.upload_id, partNumber, 300);
    if ('refused' in signed) return storeRefused();
    parts.push({ ...signed, partNumber });
  }
  return { referenceId: row.id, status: 'pending', partBytes: row.part_bytes, parts };
}

/** A start asked again: fresh links, once the store says it still has the upload they are for. */
export async function renewReferenceParts(
  tx: TenantQuery,
  row: ReferenceRow,
  store: ObjectTransfers,
): Promise<ReferenceStarted | CommandRefusal> {
  const closed = notPending(row) ?? (await uploadsClosed(tx, 'links'));
  if (closed !== undefined) return closed;
  if (row.upload_id === null) return storeRefused();
  const held = await store.listParts(row.object_key, row.upload_id);
  return 'refused' in held ? unlisted(held) : await signReferenceParts(row, store);
}

export interface ReferenceParts {
  readonly referenceId: string;
  readonly partBytes: number;
  readonly held: readonly StoredPart[];
  readonly signed: ReferenceStarted['parts'];
}

export async function resumeReferenceUpload(
  tx: TenantQuery,
  row: ReferenceRow,
  store: ObjectTransfers,
): Promise<ReferenceParts | CommandRefusal> {
  const closed = notPending(row) ?? (await uploadsClosed(tx, 'links'));
  if (closed !== undefined) return closed;
  if (row.upload_id === null) return storeRefused();
  const held = await store.listParts(row.object_key, row.upload_id);
  if ('refused' in held) return unlisted(held);
  const count = Math.ceil(Number(row.declared_bytes) / row.part_bytes);
  if (
    held.length > count ||
    new Set(held.map((part) => part.partNumber)).size !== held.length ||
    held.some(
      (part) =>
        !Number.isSafeInteger(part.partNumber) ||
        part.partNumber < 1 ||
        part.partNumber > count ||
        !Number.isSafeInteger(part.byteCount) ||
        part.byteCount < 1 ||
        part.byteCount > row.part_bytes,
    )
  )
    return storeRefused();
  const signed = await signReferenceParts(row, store);
  return 'refused' in signed
    ? signed
    : { referenceId: row.id, partBytes: row.part_bytes, held, signed: signed.parts };
}

const unusableParts = (
  declared: ReferenceDeclaration,
  partBytes: number,
): CommandRefusal | undefined =>
  Number.isSafeInteger(partBytes) &&
  partBytes >= 1 &&
  Math.ceil(declared.byteCount / partBytes) <= 1024
    ? undefined
    : storeRefused();

export async function startReferenceUpload(
  tx: TenantQuery,
  clientId: string,
  owner: ReferenceOwner,
  declared: ReferenceDeclaration,
  store: ObjectTransfers,
  judge: ReferenceJudge,
): Promise<ReferenceStarted | CommandRefusal> {
  const admission = referenceAdmission(declared) ?? unusableParts(declared, store.partBytes);
  if (admission !== undefined) return admission;
  // The right first, so a caller without it learns nothing of the switch or the limits; the limits
  // last, as they hold the business's lock.
  const denied =
    (await lockReferenceClient(tx, clientId)) ??
    (await judge(clientId)) ??
    (await uploadsClosed(tx, 'a start')) ??
    (await referenceOverLimit(tx, owner, declared.byteCount));
  if (denied !== undefined) return denied;
  const made = await insertReference(tx, clientId, owner, declared, store.partBytes);
  let openedId: string | undefined;
  try {
    const opened = await store.open(made.key);
    if ('refused' in opened) return storeRefused();
    openedId = opened.uploadId;
    await tx.query(
      `update public.client_references set upload_id = $3 where business_id = $1 and id = $2`,
      [tx.businessId, made.referenceId, opened.uploadId],
    );
    const answer = await signReferenceParts(
      {
        id: made.referenceId,
        object_key: made.key,
        upload_id: opened.uploadId,
        part_bytes: store.partBytes,
        declared_bytes: String(declared.byteCount),
      },
      store,
    );
    if ('refused' in answer) await store.abort(made.key, opened.uploadId);
    return answer;
  } catch {
    if (openedId !== undefined) await store.abort(made.key, openedId).catch(() => false);
    return storeRefused();
  }
}
