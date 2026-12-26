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
import { deploymentReferenceStore } from './context.ts';
import { endedAfterWaits } from './live-correction-standing.ts';
import { storeOff } from './reference-authority.ts';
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
  const ended = await endedAfterWaits(tx, {
    partyId: row.client_id,
    covering: { subjects: subjectsOf(session), collection: 'questionnaire', action: 'write' },
  });
  if (ended !== undefined) return ended;
  if (row.status === 'removing')
    return refuseCommand('UPLOAD_NOT_OPEN', [], ['This reference is being removed.']);
  // A whole file takes no part any more, whatever became of it: the start says where it stands and
  // signs nothing, and a resume has nothing to go on with.
  if (row.status !== 'pending') {
    if (command === 'reference.upload_parts')
      return refuseCommand('UPLOAD_NOT_OPEN', [], ['This upload is no longer pending.']);
    const { status, refusal } = row;
    const state = refusal === null ? { status } : { status, refusal };
    return { ...stored, detail: { ...stored.detail, ...state, parts: [] } };
  }
  const store = deploymentReferenceStore(tx.businessId);
  if (store === undefined) return storeOff();
  try {
    const signed =
      command === 'reference.upload_parts'
        ? await resumeReferenceUpload(tx, row, store)
        : await renewReferenceParts(tx, row, store);
    return 'refused' in signed ? signed : { ...stored, detail: { ...signed } };
  } catch {
    return refuseCommand('STORE_REFUSED', [], ['Try the reference upload again.']);
  }
}
