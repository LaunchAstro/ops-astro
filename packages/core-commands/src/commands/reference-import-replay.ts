// SPDX-License-Identifier: AGPL-3.0-only
import { z } from 'zod';
import { declarationOf } from '../../../core-wire/src/index.ts';
import {
  referenceExportIdSchema,
  referenceImportUploadSchema,
  type ReferenceImportUpload,
} from '../../../core-wire/src/reference-import.ts';
import {
  completeReferenceUpload,
  lockOwnedReference,
  lockReferenceClient,
  referenceMissing,
  refuseCommand,
  resumeReferenceUpload,
  type CommandRefusal,
  type ReferenceRefusal,
  type Session,
  type TenantQuery,
} from '../../../core-records/src/index.ts';
import type { CommandHandle, CommandResult } from './register-store.ts';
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

export async function sourceRow(tx: TenantQuery, sourceId: string): Promise<CopyRow | undefined> {
  const [row] = await tx.query<CopyRow>(
    `select * from public.client_reference_copies where business_id = $1 and voice_source_id = $2 for update`,
    [tx.businessId, sourceId],
  );
  return row;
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

/**
 * A file an earlier run staged, where it stands now, for a new run and for one sent again. The links
 * of a pending file are signed anew, by the resume that asks the switch; a whole one's never.
 */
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

/** What a prepare's receipt kept: which uploads it staged, and what it said of the other files. */
const keptSchema = z.object({
  uploads: z.array(
    z.object({ voiceReferenceId: referenceExportIdSchema, referenceId: referenceExportIdSchema }),
  ),
  skipped: z.array(referenceExportIdSchema),
  // A receipt written before files waited for a check names none.
  waiting: z.array(referenceExportIdSchema).default([]),
  refused: z.array(z.object({ voiceReferenceId: referenceExportIdSchema, code: z.string() })),
});

/** Store identities, then sign fresh upload capabilities only after current authority is checked. */
export function keepImportReceipt(handle: CommandHandle): CommandHandle {
  const parsed = z.array(referenceImportUploadSchema).safeParse(handle.detail['uploads']);
  const uploads = parsed.success
    ? parsed.data.map(({ voiceReferenceId, referenceId }) => ({ voiceReferenceId, referenceId }))
    : [];
  return { ...handle, detail: { ...handle.detail, uploads } };
}
export async function replayReferenceImport(
  tx: TenantQuery,
  session: Session,
  stored: CommandHandle,
): Promise<CommandResult> {
  const client = referenceExportIdSchema.safeParse(stored.detail['clientId']);
  if (!client.success) return referenceMissing();
  const context: ImportContext = { session, declaration: declarationOf('reference.import') };
  const denied = (await lockReferenceClient(tx, client.data)) ?? (await importJudge(tx, context)());
  if (denied !== undefined) return denied;
  if (stored.detail['phase'] !== 'prepare') return stored;
  const kept = keptSchema.safeParse(stored.detail);
  if (!kept.success) return referenceMissing();
  // Each staged file where it stands now, beside what the first answer said of the others.
  const { uploads: staged, ...others } = kept.data;
  const now = { ...others, uploads: [] as ReferenceImportUpload[] };
  for (const identity of staged) {
    // oxlint-disable-next-line no-await-in-loop -- hold the client's source identities in a stable order
    const source = await sourceRow(tx, identity.voiceReferenceId);
    if (
      source === undefined ||
      source.client_id !== client.data ||
      source.reference_id !== identity.referenceId
    )
      return referenceMissing();
    if (source.copied_at !== null) {
      now.skipped.push(source.voice_source_id);
      continue;
    }
    try {
      // oxlint-disable-next-line no-await-in-loop -- sign only the currently owned pending upload
      const resumed = await alreadyStaged(tx, context, source);
      if ('refused' in resumed) return resumed;
      tallyStaged(now, source.voice_source_id, resumed);
    } catch {
      return refuseCommand('STORE_REFUSED', [], ['Try the reference upload again.']);
    }
  }
  return { ...stored, detail: { ...stored.detail, ...now } };
}
