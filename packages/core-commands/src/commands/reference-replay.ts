// SPDX-License-Identifier: AGPL-3.0-only
import {
  isUuid,
  refuseCommand,
  subjectsOf,
  type Session,
  type TenantQuery,
  lockOwnedReference,
  resumeReferenceUpload,
  renewReferenceParts,
  referenceMissing,
} from '../../../core-records/src/index.ts';
import { keepImportReceipt } from './reference-import-replay.ts';
import { deploymentMediaStore } from './context.ts';
import { endedRefusal, standsAfterWaits } from './live-correction-standing.ts';
import type { CommandHandle, CommandResult } from './register-store.ts';

export function keepReferenceReceipt(command: string, handle: CommandHandle): CommandHandle {
  if (command === 'reference.import') return keepImportReceipt(handle);
  if (command !== 'reference.upload_start' && command !== 'reference.upload_parts') return handle;
  const { parts: _parts, signed: _signed, ...detail } = handle.detail;
  return { ...handle, detail };
}

export async function replayReferenceUpload(
  tx: TenantQuery,
  session: Session,
  stored: CommandHandle,
  command: string,
): Promise<CommandResult> {
  const referenceId = stored.detail['referenceId'];
  if (!isUuid(referenceId)) return referenceMissing();
  const row = await lockOwnedReference(tx, String(referenceId), session.personId);
  if ('refused' in row) return row;
  const stood = await standsAfterWaits(tx, {
    partyId: row.client_id,
    covering: { subjects: subjectsOf(session), collection: 'questionnaire', action: 'write' },
  });
  if (stood !== 'stands') return endedRefusal(stood, false);
  if (row.status === 'removing')
    return refuseCommand('UPLOAD_NOT_OPEN', [], ['This reference is being removed.']);
  if (row.status === 'ready')
    return command === 'reference.upload_parts'
      ? refuseCommand('UPLOAD_NOT_OPEN', [], ['This upload is no longer pending.'])
      : { ...stored, detail: { ...stored.detail, status: 'ready', parts: [] } };
  const store = deploymentMediaStore(tx.businessId);
  if (store === undefined)
    return refuseCommand('MEDIA_STORE_OFF', [], ['The operator must configure reference storage.']);
  try {
    const signed =
      command === 'reference.upload_parts'
        ? await resumeReferenceUpload(row, store)
        : await renewReferenceParts(row, store);
    return 'refused' in signed ? signed : { ...stored, detail: { ...signed } };
  } catch {
    return refuseCommand('STORE_REFUSED', [], ['Try the reference upload again.']);
  }
}
