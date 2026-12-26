// SPDX-License-Identifier: AGPL-3.0-only
import { z } from 'zod';
import { declarationOf } from '../../../core-wire/src/index.ts';
import {
  referenceExportIdSchema,
  referenceImportUploadSchema,
  type ReferenceImportUpload,
} from '../../../core-wire/src/reference-import.ts';
import {
  lockReferenceClient,
  referenceMissing,
  refuseCommand,
  type Session,
  type TenantQuery,
} from '../../../core-records/src/index.ts';
import type { CommandHandle, CommandResult } from './register-store.ts';
import { sourceRow } from './reference-import.ts';
import {
  alreadyStaged,
  importJudge,
  tallyStaged,
  type ImportContext,
} from './reference-import-staged.ts';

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
