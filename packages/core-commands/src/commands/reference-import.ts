// SPDX-License-Identifier: AGPL-3.0-only
import { createHash } from 'node:crypto';
import {
  referenceImportUploadSchema,
  referenceImportPayloadSchema as payloadSchema,
  type ReferenceExportFile,
  type ReferenceImportDetail,
  type ReferenceImportUpload,
} from '../../../core-wire/src/reference-import.ts';
import {
  completeReferenceUpload,
  lockOwnedReference,
  lockReferenceClient,
  referenceAdmission,
  referenceInvalid,
  refuseCommand,
  resumeReferenceUpload,
  startReferenceUpload,
  type CommandRefusal,
  type TenantQuery,
} from '../../../core-records/src/index.ts';
import { deploymentMediaStore, type CommandContext } from './context.ts';
import { writerStillHolds, endedRefusal } from './live-correction-standing.ts';
import { applied, refused, type HandlerOutcome } from './outcome.ts';
import { referenceScanner } from './reference-runtime.ts';

export type ImportContext = Pick<CommandContext, 'session' | 'declaration' | 'standsNow'>;
interface CopyRow {
  readonly voice_source_id: string;
  readonly client_id: string;
  readonly reference_id: string;
  readonly manifest_digest: string;
  readonly copied_at: Date | null;
}
interface Tally {
  copied: string[];
  skipped: string[];
  planned: string[];
  refused: { voiceReferenceId: string; code: string }[];
  uploads: ReferenceImportUpload[];
}
function empty(): Tally {
  return { copied: [], skipped: [], planned: [], refused: [], uploads: [] };
}
export async function sourceRow(tx: TenantQuery, sourceId: string): Promise<CopyRow | undefined> {
  const [row] = await tx.query<CopyRow>(
    `select * from public.client_reference_copies where business_id = $1 and voice_source_id = $2 for update`,
    [tx.businessId, sourceId],
  );
  return row;
}
const manifestDigest = (file: ReferenceExportFile): string =>
  `sha256:${createHash('sha256').update(JSON.stringify(file)).digest('hex')}`;
const storeOff = (): CommandRefusal =>
  refuseCommand('MEDIA_STORE_OFF', [], ['The operator must configure reference storage.']);
export const importJudge: (
  tx: TenantQuery,
  context: ImportContext,
) => () => Promise<CommandRefusal | undefined> =
  (tx: TenantQuery, context: ImportContext) => async (): Promise<CommandRefusal | undefined> => {
    const stood = await writerStillHolds(tx, context);
    return stood === 'stands' ? await context.standsNow?.() : endedRefusal(stood, false);
  };
async function persistSource(
  tx: TenantQuery,
  file: ReferenceExportFile,
  referenceId: string,
): Promise<void> {
  await tx.query(
    `insert into public.client_reference_copies
    (business_id, voice_source_id, client_id, reference_id, manifest_digest, source_uploaded_at)
    values ($1,$2,$3,$4,$5,$6) on conflict (business_id, voice_source_id)
    do update set reference_id = excluded.reference_id`,
    [
      tx.businessId,
      file.voiceReferenceId,
      file.clientId,
      referenceId,
      manifestDigest(file),
      file.uploadedAt,
    ],
  );
  await tx.query(
    `update public.client_references set kind=$3, direction=$4, current_fit=$5,
    likes=$6, dislikes=$7, desired_changes=$8 where business_id=$1 and id=$2`,
    [
      tx.businessId,
      referenceId,
      file.kind,
      file.direction,
      file.currentFit,
      file.likes,
      file.dislikes,
      file.desiredChanges,
    ],
  );
}
export async function alreadyStaged(
  tx: TenantQuery,
  context: ImportContext,
  row: CopyRow,
): Promise<ReferenceImportUpload | CommandRefusal> {
  const reference = await lockOwnedReference(tx, row.reference_id, context.session.personId);
  if ('refused' in reference) return reference;
  const denied = await importJudge(tx, context)();
  if (denied !== undefined) return denied;
  const store = deploymentMediaStore(tx.businessId);
  if (store === undefined) return storeOff();
  const resumed = await resumeReferenceUpload(reference, store);
  if ('refused' in resumed) return resumed;
  const upload = referenceImportUploadSchema.safeParse({
    voiceReferenceId: row.voice_source_id,
    referenceId: row.reference_id,
    partBytes: resumed.partBytes,
    parts: resumed.signed,
  });
  return upload.success
    ? upload.data
    : refuseCommand('STORE_REFUSED', [], ['Try the reference upload again.']);
}
async function startCopy(
  tx: TenantQuery,
  context: ImportContext,
  file: ReferenceExportFile,
  tally: Tally,
): Promise<void> {
  const store = deploymentMediaStore(tx.businessId);
  if (store === undefined) {
    tally.refused.push({ voiceReferenceId: file.voiceReferenceId, code: storeOff().code });
    return;
  }
  await tx.query('savepoint reference_copy_start');
  const started = await startReferenceUpload(
    tx,
    file.clientId,
    context.session,
    file,
    store,
    importJudge(tx, context),
  );
  if ('refused' in started) {
    await tx.query('rollback to savepoint reference_copy_start');
    tally.refused.push({ voiceReferenceId: file.voiceReferenceId, code: started.code });
    return;
  }
  await persistSource(tx, file, started.referenceId);
  await tx.query('release savepoint reference_copy_start');
  const upload = referenceImportUploadSchema.safeParse({
    ...started,
    voiceReferenceId: file.voiceReferenceId,
  });
  if (!upload.success) throw new Error('Invalid reference transfer');
  tally.uploads.push(upload.data);
}
async function prepareFile(
  tx: TenantQuery,
  context: ImportContext,
  file: ReferenceExportFile,
  apply: boolean,
  tally: Tally,
): Promise<void> {
  const row = await sourceRow(tx, file.voiceReferenceId);
  if (
    row !== undefined &&
    (row.client_id !== file.clientId || row.manifest_digest !== manifestDigest(file))
  ) {
    tally.refused.push({ voiceReferenceId: file.voiceReferenceId, code: 'SOURCE_MISMATCH' });
    return;
  }
  if (row !== undefined && row.copied_at !== null) {
    tally.skipped.push(file.voiceReferenceId);
    return;
  }
  const admission = referenceAdmission(file);
  if (admission !== undefined) {
    tally.refused.push({ voiceReferenceId: file.voiceReferenceId, code: admission.code });
    return;
  }
  if (!apply) {
    tally.planned.push(file.voiceReferenceId);
    return;
  }
  if (row !== undefined) {
    const exists = await tx.query(
      'select 1 from public.client_references where business_id=$1 and id=$2',
      [tx.businessId, row.reference_id],
    );
    if (exists.length > 0) {
      const upload = await alreadyStaged(tx, context, row);
      if ('refused' in upload)
        tally.refused.push({ voiceReferenceId: file.voiceReferenceId, code: upload.code });
      else tally.uploads.push(upload);
      return;
    }
  }
  await startCopy(tx, context, file, tally);
}
async function completeFile(
  tx: TenantQuery,
  context: ImportContext,
  clientId: string,
  sourceId: string,
  tally: Tally,
): Promise<void> {
  const row = await sourceRow(tx, sourceId);
  if (row === undefined || row.client_id !== clientId) {
    tally.refused.push({ voiceReferenceId: sourceId, code: 'NOT_FOUND' });
    return;
  }
  if (row.copied_at !== null) {
    tally.skipped.push(sourceId);
    return;
  }
  const store = deploymentMediaStore(tx.businessId);
  if (store === undefined) {
    tally.refused.push({ voiceReferenceId: sourceId, code: storeOff().code });
    return;
  }
  const result = await completeReferenceUpload(
    tx,
    row.reference_id,
    context.session.personId,
    store,
    referenceScanner(),
    importJudge(tx, context),
  );
  if ('refused' in result) {
    tally.refused.push({ voiceReferenceId: sourceId, code: result.code });
    return;
  }
  await tx.query(
    'update public.client_reference_copies set copied_at=clock_timestamp() where business_id=$1 and voice_source_id=$2',
    [tx.businessId, sourceId],
  );
  tally.copied.push(sourceId);
}

export async function importReferences(
  tx: TenantQuery,
  context: ImportContext,
  request: {
    readonly phase?: unknown;
    readonly clientId: unknown;
    readonly files?: unknown;
    readonly voiceReferenceIds?: unknown;
    readonly apply?: unknown;
  },
): Promise<HandlerOutcome> {
  const parsed = payloadSchema.safeParse(request);
  if (!parsed.success) return refused(referenceInvalid([]));
  const payload = parsed.data;
  const ids =
    payload.phase === 'prepare'
      ? payload.files.map((file) => file.voiceReferenceId)
      : payload.voiceReferenceIds;
  if (
    new Set(ids).size !== ids.length ||
    (payload.phase === 'prepare' &&
      payload.files.some((file) => file.clientId !== payload.clientId))
  )
    return refused(referenceInvalid([]));
  const tally = empty();
  const denied =
    (await lockReferenceClient(tx, payload.clientId)) ?? (await importJudge(tx, context)());
  if (denied !== undefined) {
    for (const voiceReferenceId of ids) tally.refused.push({ voiceReferenceId, code: denied.code });
  } else if (payload.phase === 'prepare') {
    for (const file of payload.files) {
      // oxlint-disable-next-line no-await-in-loop -- the client lock covers each source in this transaction
      await prepareFile(tx, context, file, payload.apply, tally);
    }
  } else {
    for (const id of payload.voiceReferenceIds) {
      // oxlint-disable-next-line no-await-in-loop -- one client's completed copies commit together
      await completeFile(tx, context, payload.clientId, id, tally);
    }
  }
  const detail: ReferenceImportDetail = tally;
  return applied(null, null, { clientId: payload.clientId, phase: payload.phase, ...detail });
}
