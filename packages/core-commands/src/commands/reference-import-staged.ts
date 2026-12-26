// SPDX-License-Identifier: AGPL-3.0-only
//
// A file an earlier import run staged, where it stands now (#4004): its upload to go on with, or
// that it is being checked, or why the check refused it. Shared by a new run and a run sent again.
import {
  referenceImportUploadSchema,
  type ReferenceImportUpload,
} from '../../../core-wire/src/reference-import.ts';
import {
  completeReferenceUpload,
  lockOwnedReference,
  refuseCommand,
  resumeReferenceUpload,
  type CommandRefusal,
  type ReferenceRefusal,
  type TenantQuery,
} from '../../../core-records/src/index.ts';
import { deploymentReferenceStore, type CommandContext } from './context.ts';
import { writerStillHolds, endedRefusal } from './live-correction-standing.ts';
import { storeOff } from './reference-authority.ts';

export type ImportContext = Pick<CommandContext, 'session' | 'declaration' | 'standsNow'>;
export interface CopyRow {
  readonly voice_source_id: string;
  readonly client_id: string;
  readonly reference_id: string;
  readonly manifest_digest: string;
  readonly copied_at: Date | null;
}
export interface StagedTally {
  /** Whole at the store and being checked: not copied yet, and nothing to do for them. */
  waiting: string[];
  refused: { voiceReferenceId: string; code: string }[];
  uploads: ReferenceImportUpload[];
}

export const importJudge =
  (tx: TenantQuery, context: ImportContext): (() => Promise<CommandRefusal | undefined>) =>
  async () => {
    const stood = await writerStillHolds(tx, context);
    return stood === 'stands' ? await context.standsNow?.() : endedRefusal(stood, false);
  };

/** A file the check refused, by its reason. The reference is removed before the file is sent anew. */
export const fileRefused = (refusal: ReferenceRefusal | null): string =>
  refusal === null ? 'FILE_REFUSED' : `FILE_${refusal.toUpperCase()}`;

/** Its upload to go on with; or `waiting`, or why it was refused. */
type Staged = ReferenceImportUpload | { readonly checked: string };

/** The links of a pending file are signed anew, by the resume that asks the switch; a whole one's never. */
export async function alreadyStaged(
  tx: TenantQuery,
  context: ImportContext,
  row: CopyRow,
): Promise<Staged | CommandRefusal> {
  const reference = await lockOwnedReference(tx, row.reference_id, context.session.personId);
  if ('refused' in reference) return reference;
  const denied = await importJudge(tx, context)();
  if (denied !== undefined) return denied;
  if (reference.status === 'waiting') return { checked: 'waiting' };
  if (reference.status === 'refused') return { checked: fileRefused(reference.refusal) };
  const store = deploymentReferenceStore(tx.businessId);
  if (store === undefined) return storeOff();
  const resumed = await resumeReferenceUpload(tx, reference, store);
  if ('refused' in resumed) {
    if (resumed.code !== 'UPLOAD_GONE') return resumed;
    // The store may have joined it already in a finish whose answer was lost: the finish asks.
    const { personId } = context.session;
    const judge = importJudge(tx, context);
    const finished = await completeReferenceUpload(tx, row.reference_id, personId, store, judge);
    if ('refused' in finished) return finished;
    return { checked: finished.status === 'refused' ? fileRefused(finished.refusal) : 'waiting' };
  }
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

/** Puts a file staged earlier where the report names it. */
export function tallyStaged(tally: StagedTally, voiceReferenceId: string, staged: Staged): void {
  if (!('checked' in staged)) tally.uploads.push(staged);
  else if (staged.checked === 'waiting') tally.waiting.push(voiceReferenceId);
  else tally.refused.push({ voiceReferenceId, code: staged.checked });
}
