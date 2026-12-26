// SPDX-License-Identifier: AGPL-3.0-only
//
// The upload limits on a client reference's start (#3187): the ones review media has, in one pool
// with it (`review/media-quota.ts`), whichever command starts the upload.

import { mediaUploadLimits } from '../identity/quota.ts';
import { refuseCommand, type CommandRefusal } from '../register.ts';
import { mediaUploadOver, type MediaUploadHolder } from '../review/media-quota.ts';
import { advisoryLock, type TenantQuery } from '../tenancy/database.ts';
import type { ReferenceOwner } from './references.ts';

/** The holders that are the caller alone, who may be told their wait: it is their own use. */
const OWN: Partial<Record<MediaUploadHolder, string>> = { actor: 'credential', person: 'person' };

/**
 * The refusal of a start that would pass a limit, or undefined. The business's lock is held from
 * here to commit, already the caller's when its judge took it, so no other start is counted
 * between this count and this start's own row.
 *
 * A business limit is refused without its wait: the seconds left would tell the caller when
 * somebody else's upload began.
 */
export async function referenceOverLimit(
  tx: TenantQuery,
  owner: ReferenceOwner,
  byteCount: number,
): Promise<CommandRefusal | undefined> {
  await advisoryLock(tx, tx.businessId.toLowerCase());
  const over = await mediaUploadOver(tx, owner, byteCount, mediaUploadLimits());
  if (over === undefined) return undefined;
  const own = OWN[over.holder];
  return refuseCommand(
    'QUOTA_EXCEEDED',
    ['mediaUploads', over.holder],
    [
      own === undefined
        ? 'This business has reached its upload limit for now; start a new upload later.'
        : `Too many uploads started for this ${own}; start a new upload in ${String(over.waitSeconds)} seconds.`,
    ],
  );
}
