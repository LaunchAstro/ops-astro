// SPDX-License-Identifier: AGPL-3.0-only
import { createHash } from 'node:crypto';
import {
  referenceImportUploadSchema,
  referenceImportPayloadSchema as payloadSchema,
  type ReferenceExportFile,
  type ReferenceImportDetail,
} from '../../../core-wire/src/reference-import.ts';
import {
  completeReferenceUpload,
  lockReferenceClient,
  referenceAdmission,
  referenceInvalid,
  startReferenceUpload,
  type TenantQuery,
} from '../../../core-records/src/index.ts';
import { deploymentReferenceStore } from './context.ts';
import { applied, refused, type HandlerOutcome } from './outcome.ts';
import { storeOff } from './reference-authority.ts';
import {
  alreadyStaged,
  fileRefused,
  importJudge,
  tallyStaged,
  type CopyRow,
  type ImportContext,
  type StagedTally,
} from './reference-import-staged.ts';

interface Tally extends StagedTally {
  copied: string[];
  skipped: string[];
  planned: string[];
}
function empty(): Tally {
  return { copied: [], waiting: [], skipped: [], planned: [], refused: [], uploads: [] };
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
async function startCopy(
  tx: TenantQuery,
  context: ImportContext,
  file: ReferenceExportFile,
  tally: Tally,
): Promise<void> {
  const store = deploymentReferenceStore(tx.businessId);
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
  if (row !== undefined && row.client_id !== file.clientId) {
    tally.refused.push({ voiceReferenceId: file.voiceReferenceId, code: 'SOURCE_MISMATCH' });
    return;
  }
  if (row !== undefined && row.copied_at !== null) {
    tally.skipped.push(file.voiceReferenceId);
    return;
  }
  if (row !== undefined && row.manifest_digest !== manifestDigest(file)) {
    tally.refused.push({ voiceReferenceId: file.voiceReferenceId, code: 'SOURCE_MISMATCH' });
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
      const staged = await alreadyStaged(tx, context, row);
      if ('refused' in staged)
        tally.refused.push({ voiceReferenceId: file.voiceReferenceId, code: staged.code });
      else tallyStaged(tally, file.voiceReferenceId, staged);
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
  const store = deploymentReferenceStore(tx.businessId);
  if (store === undefined) {
    tally.refused.push({ voiceReferenceId: sourceId, code: storeOff().code });
    return;
  }
  const result = await completeReferenceUpload(
    tx,
    row.reference_id,
    context.session.personId,
    store,
    importJudge(tx, context),
  );
  if ('refused' in result) tally.refused.push({ voiceReferenceId: sourceId, code: result.code });
  else if (result.status === 'refused')
    tally.refused.push({ voiceReferenceId: sourceId, code: fileRefused(result.refusal) });
  // Whole is not copied: only a file that passed its check is.
  else tally[result.status === 'ready' ? 'copied' : 'waiting'].push(sourceId);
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
  const denied =
    (await lockReferenceClient(tx, payload.clientId)) ?? (await importJudge(tx, context)());
  if (denied !== undefined) return refused(denied);
  const tally = empty();
  if (payload.phase === 'prepare') {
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
