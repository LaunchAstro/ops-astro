// SPDX-License-Identifier: AGPL-3.0-only
import type { Session, TenantQuery } from '../../../core-records/src/index.ts';
import type { HandoffReference } from '../../../core-wire/src/index.ts';
import type { CommandRefusal } from '../commands/refusal.ts';
import { serveReferenceList, signReferenceDownload } from './references-read.ts';

// The signed-reader implementation must use this transaction and the held client lock.
// It returns only ready files with attachment downloads, never pending uploads or object keys.
export type HandoffReferencesReader = (
  tx: TenantQuery,
  session: Session,
  clientId: string,
) => Promise<readonly HandoffReference[] | CommandRefusal>;

export const readHandoffReferences: HandoffReferencesReader = async (tx, session, clientId) => {
  const listed = await serveReferenceList(tx, session, clientId, 'manage');
  if ('refused' in listed) return listed;
  const references: HandoffReference[] = [];
  for (const reference of listed.references) {
    if (reference.status !== 'ready') continue;
    // oxlint-disable-next-line no-await-in-loop -- one client-held transaction signs files in list order
    const signed = await signReferenceDownload(tx, session, reference.referenceId, 'manage');
    if ('refused' in signed) return signed;
    references.push({
      referenceId: reference.referenceId,
      clientId: reference.clientId,
      originalName: reference.originalName,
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
  return references;
};
