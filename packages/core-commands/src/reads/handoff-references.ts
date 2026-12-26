// SPDX-License-Identifier: AGPL-3.0-only
import {
  countBeingChecked,
  type Session,
  type TenantQuery,
} from '../../../core-records/src/index.ts';
import type { HandoffLeftOut, HandoffReference } from '../../../core-wire/src/index.ts';
import type { CommandRefusal } from '../commands/refusal.ts';
import { serveReferenceList, signReferenceDownload } from './references-read.ts';

export interface HandoffFiles {
  readonly references: readonly HandoffReference[];
  readonly leftOut: readonly HandoffLeftOut[];
  readonly beingChecked: number;
}

// The signed-reader implementation must use this transaction and the held client lock.
// It returns only ready files with attachment downloads, never pending uploads or object keys.
export type HandoffReferencesReader = (
  tx: TenantQuery,
  session: Session,
  clientId: string,
) => Promise<HandoffFiles | CommandRefusal>;

const CHANGED =
  'This file changed after it was checked, so it is not handed over. Ask for it to be uploaded again.';

export const readHandoffReferences: HandoffReferencesReader = async (tx, session, clientId) => {
  const listed = await serveReferenceList(tx, session, clientId, 'manage');
  if ('refused' in listed) return listed;
  const references: HandoffReference[] = [];
  const leftOut: HandoffLeftOut[] = [];
  for (const reference of listed.references) {
    if (reference.status !== 'ready') continue;
    const { referenceId, originalName } = reference;
    // oxlint-disable-next-line no-await-in-loop -- one client-held transaction signs files in list order
    const signed = await signReferenceDownload(tx, session, referenceId, 'manage');
    if ('refused' in signed) {
      // Listed as ready, so this one file is no longer the one that was checked. Any other refusal is
      // a right that ended or a store that is off or silent: it passes, or it holds for every file,
      // and an answer without them could be taken for whole.
      if (signed.code !== 'REFERENCE_NOT_READY') return signed;
      leftOut.push({ referenceId, originalName, code: signed.code, reason: CHANGED });
      continue;
    }
    references.push({
      referenceId,
      clientId: reference.clientId,
      originalName,
      type: reference.type,
      byteCount: reference.byteCount,
      digest: reference.digest,
      status: 'ready',
      kind: reference.kind,
      direction: reference.direction,
      currentFit: reference.currentFit,
      likes: reference.likes,
      dislikes: reference.dislikes,
      desiredChanges: reference.desiredChanges,
      download: {
        referenceId: signed.referenceId,
        url: signed.url,
        method: signed.method,
        expiresAt: signed.expiresAt,
      },
    });
  }
  return { references, leftOut, beingChecked: await countBeingChecked(tx, clientId) };
};
