// SPDX-License-Identifier: AGPL-3.0-only
import {
  isUuid,
  refuseCommand,
  type TenantQuery,
  completeReferenceUpload,
  referenceAdmission,
  resumeReferenceUpload,
  startReferenceUpload,
  lockOwnedReference,
  referenceInvalid,
  referenceMissing,
  referenceText,
  type ReferenceDeclaration,
} from '../../../core-records/src/index.ts';
import { deploymentMediaStore, type CommandContext } from './context.ts';
import type { RequestOf } from './handler-types.ts';
import { applied, refused, type HandlerOutcome } from './outcome.ts';
import { referenceJudge } from './reference-authority.ts';
import { referenceScanner } from './reference-runtime.ts';

const storeOff = () =>
  refuseCommand('MEDIA_STORE_OFF', [], ['The operator must configure reference storage.']);

function declaration(
  request: RequestOf<'reference.upload_start'>,
): ReferenceDeclaration | undefined {
  const { originalName, type, byteCount, digest } = request;
  if (
    !referenceText(originalName, 255) ||
    originalName.trim() === '' ||
    typeof type !== 'string' ||
    !Number.isSafeInteger(byteCount) ||
    Number(byteCount) < 1 ||
    typeof digest !== 'string' ||
    !/^sha256:[0-9a-f]{64}$/u.test(digest)
  )
    return undefined;
  return { originalName, type, byteCount: Number(byteCount), digest };
}

export async function startReference(
  tx: TenantQuery,
  context: CommandContext,
  request: RequestOf<'reference.upload_start'>,
): Promise<HandlerOutcome> {
  if (!isUuid(request.clientId)) return refused(referenceMissing());
  const declared = declaration(request);
  if (declared === undefined)
    return refused(referenceInvalid(['originalName', 'type', 'byteCount', 'digest']));
  const admission = referenceAdmission(declared);
  if (admission !== undefined) return refused(admission);
  const store = deploymentMediaStore(tx.businessId);
  if (store === undefined) return refused(storeOff());
  const started = await startReferenceUpload(
    tx,
    String(request.clientId).toLowerCase(),
    context.session,
    declared,
    store,
    referenceJudge(tx, context),
  );
  return 'refused' in started ? refused(started) : applied(null, null, { ...started });
}

export async function completeReference(
  tx: TenantQuery,
  context: CommandContext,
  request: RequestOf<'reference.upload_complete'>,
): Promise<HandlerOutcome> {
  if (!isUuid(request.referenceId)) return refused(referenceMissing());
  const store = deploymentMediaStore(tx.businessId);
  if (store === undefined) return refused(storeOff());
  const done = await completeReferenceUpload(
    tx,
    String(request.referenceId).toLowerCase(),
    context.session.personId,
    store,
    referenceScanner(),
    referenceJudge(tx, context),
  );
  return 'refused' in done ? refused(done) : applied(null, null, { ...done });
}

export async function referenceParts(
  tx: TenantQuery,
  context: CommandContext,
  request: RequestOf<'reference.upload_parts'>,
): Promise<HandlerOutcome> {
  if (!isUuid(request.referenceId)) return refused(referenceMissing());
  const row = await lockOwnedReference(
    tx,
    String(request.referenceId).toLowerCase(),
    context.session.personId,
  );
  if ('refused' in row) return refused(row);
  const denied = await referenceJudge(tx, context)(row.client_id);
  if (denied !== undefined) return refused(denied);
  const store = deploymentMediaStore(tx.businessId);
  if (store === undefined) return refused(storeOff());
  try {
    const parts = await resumeReferenceUpload(row, store);
    return 'refused' in parts ? refused(parts) : applied(null, null, { ...parts });
  } catch {
    return refused(
      refuseCommand('STORE_REFUSED', [], ['Try resuming the reference upload again.']),
    );
  }
}
