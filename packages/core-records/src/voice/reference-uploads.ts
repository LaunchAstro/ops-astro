// SPDX-License-Identifier: AGPL-3.0-only
import { createHash } from 'node:crypto';
import { refuseCommand, type CommandRefusal } from '../register.ts';
import type { TenantQuery } from '../tenancy/database.ts';
import type { ObjectTransfers, SignedTransfer, StoredPart } from '../review/storage.ts';
import {
  admitCompleted,
  refusalAtStart,
  type UploadDeclaration,
} from '../review/upload-contract.ts';
import { objectChunks, type MediaScanner } from '../review/media-scan.ts';
import {
  insertReference,
  lockOwnedReference,
  lockReferenceClient,
  type ReferenceOwner,
  type ReferenceJudge,
  type ReferenceRow,
} from './references.ts';
import { referenceOverLimit } from './reference-quota.ts';
import { referenceUploadGone } from './reference-refusals.ts';
import { MOST_REFERENCE_BYTES, type ReferenceDeclaration } from './reference-types.ts';

const storeRefused = (): CommandRefusal =>
  refuseCommand('STORE_REFUSED', [], ['Try the reference upload again.']);
const failure = (
  code: 'UPLOAD_MISMATCH' | 'TYPE_MISMATCH' | 'REFERENCE_SCAN_FAILED',
): CommandRefusal =>
  refuseCommand(code, [], ['Remove this pending reference and upload the file again.']);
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

export async function signReferenceParts(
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
  row: ReferenceRow,
  store: ObjectTransfers,
): Promise<ReferenceStarted | CommandRefusal> {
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
  row: ReferenceRow,
  store: ObjectTransfers,
): Promise<ReferenceParts | CommandRefusal> {
  if (row.status !== 'pending' || row.upload_id === null)
    return refuseCommand('UPLOAD_NOT_OPEN', [], ['This upload is no longer pending.']);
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

export async function startReferenceUpload(
  tx: TenantQuery,
  clientId: string,
  owner: ReferenceOwner,
  declared: ReferenceDeclaration,
  store: ObjectTransfers,
  judge: ReferenceJudge,
): Promise<ReferenceStarted | CommandRefusal> {
  const admission = referenceAdmission(declared);
  if (admission !== undefined) return admission;
  if (
    !Number.isSafeInteger(store.partBytes) ||
    store.partBytes < 1 ||
    Math.ceil(declared.byteCount / store.partBytes) > 1024
  )
    return storeRefused();
  // The limits last, so a caller without the right to upload here learns nothing of them.
  const denied =
    (await lockReferenceClient(tx, clientId)) ??
    (await judge(clientId)) ??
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

async function scanReference(
  store: ObjectTransfers,
  row: ReferenceRow,
  scanner: MediaScanner,
): Promise<boolean> {
  const hash = createHash('sha256');
  let count = 0;
  let exhausted = false;
  const deadline = Date.now() + 30_000;
  async function* chunks(): AsyncGenerator<Uint8Array> {
    for await (const bytes of objectChunks(store, row.object_key, Number(row.declared_bytes))) {
      if (Date.now() >= deadline) throw new Error('Reference scan deadline');
      count += bytes.length;
      hash.update(bytes);
      yield bytes;
    }
    exhausted = true;
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const verdict = await Promise.race([
      scanner.scan(chunks()),
      new Promise<'failed'>((resolve) => {
        timer = setTimeout(() => resolve('failed'), 30_000);
      }),
    ]);
    return (
      verdict === 'passed' &&
      exhausted &&
      count === Number(row.declared_bytes) &&
      `sha256:${hash.digest('hex')}` === row.declared_digest
    );
  } finally {
    clearTimeout(timer);
  }
}

async function completeReferenceObject(
  row: ReferenceRow,
  store: ObjectTransfers,
  scanner: MediaScanner,
): Promise<CommandRefusal | undefined> {
  if (row.upload_id === null) return storeRefused();
  const parts = await store.listParts(row.object_key, row.upload_id);
  if ('refused' in parts) return storeRefused();
  const count = Math.ceil(Number(row.declared_bytes) / row.part_bytes);
  const sorted = parts.toSorted((a, b) => a.partNumber - b.partNumber);
  if (sorted.length !== count || sorted.some((part, i) => part.partNumber !== i + 1))
    return refuseCommand('UPLOAD_INCOMPLETE', [], ['Upload every part before completing.']);
  const completed = await store.complete(
    row.object_key,
    row.upload_id,
    sorted.map((part) => part.partNumber),
  );
  if ('refused' in completed) return storeRefused();
  let refused: CommandRefusal | undefined;
  try {
    if (
      completed.byteCount !== Number(row.declared_bytes) ||
      (completed.digest !== null && completed.digest !== row.declared_digest)
    )
      refused = failure('UPLOAD_MISMATCH');
    else {
      const admitted = await admitCompleted(
        store,
        row.object_key,
        referenceAsset({
          originalName: '',
          type: row.declared_type,
          byteCount: Number(row.declared_bytes),
          digest: row.declared_digest,
        }),
      );
      if (admitted.verdict === 'refused') refused = failure('TYPE_MISMATCH');
      else if (!(await scanReference(store, row, scanner)))
        refused = failure('REFERENCE_SCAN_FAILED');
    }
  } catch {
    refused = storeRefused();
  }
  if (refused !== undefined && (await store.remove(row.object_key)) !== true) return storeRefused();
  return refused;
}

export async function completeReferenceUpload(
  tx: TenantQuery,
  referenceId: string,
  personId: string,
  store: ObjectTransfers,
  scanner: MediaScanner | undefined,
  judge: ReferenceJudge,
): Promise<{ readonly referenceId: string; readonly status: 'ready' } | CommandRefusal> {
  const row = await lockOwnedReference(tx, referenceId, personId);
  if ('refused' in row) return row;
  const denied = await judge(row.client_id);
  if (denied !== undefined) return denied;
  if (row.status === 'ready') return { referenceId, status: 'ready' };
  if (row.status === 'removing')
    return refuseCommand('UPLOAD_NOT_OPEN', [], ['This reference is being removed.']);
  if (scanner === undefined)
    return refuseCommand(
      'REFERENCE_SCAN_UNAVAILABLE',
      [],
      ['The operator must configure reference scanning.'],
    );
  try {
    const failed = await completeReferenceObject(row, store, scanner);
    if (failed !== undefined) return failed;
  } catch {
    return storeRefused();
  }
  await tx.query(
    `update public.client_references set status = 'ready', scan_engine = $3,
      scanned_at = clock_timestamp(), updated_at = clock_timestamp()
    where business_id = $1 and id = $2`,
    [tx.businessId, referenceId, scanner.engine],
  );
  return { referenceId, status: 'ready' };
}
