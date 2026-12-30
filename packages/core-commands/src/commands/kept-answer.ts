// SPDX-License-Identifier: AGPL-3.0-only
//
// What the register keeps of a success beside its answer, and how the two are told apart again
// when the same operation is sent once more (`envelope.ts`).

import { isCommandRefusal, type CommandRefusal } from './refusal.ts';
import type { Applied } from './outcome.ts';
import { keepReferenceReceipt } from './reference-replay.ts';
import type { CommandHandle, CommandResult } from './register-store.ts';

/**
 * The handle as the register keeps it. An agent credential's secret (API-2) is
 * in the first answer alone: the row keeps it null, and the issuer's replay
 * derives it again (`replayIssue`).
 */
function withoutSecret(handle: CommandHandle): CommandHandle {
  if (!('credential' in handle.detail)) return handle;
  return { ...handle, detail: { ...handle.detail, credential: null } };
}

/** A success as the register keeps it: the answer, and beside it what no answer carries. */
type KeptHandle = CommandHandle & Pick<Applied, 'auditSubjectId' | 'uploadCharge'>;

/** A promote's or demote's audit names the mandate (`auditSubjectId`); its replay names it too. */
export const keptOf = (
  handle: CommandHandle,
  { auditSubjectId, uploadCharge }: Applied,
): KeptHandle => ({
  ...withoutSecret(keepReferenceReceipt(handle.command, handle)),
  ...(auditSubjectId === undefined ? {} : { auditSubjectId }),
  ...(uploadCharge === undefined ? {} : { uploadCharge }),
});

/** The stored answer, and the record its audit event named (null for a refusal). */
export function keptApart(result: unknown): { stored: CommandResult; subject: string | null } {
  const kept = result as CommandRefusal | KeptHandle;
  if (isCommandRefusal(kept)) return { stored: kept, subject: null };
  const { auditSubjectId, uploadCharge: _charge, ...stored } = kept;
  return { stored, subject: auditSubjectId ?? stored.recordId };
}
