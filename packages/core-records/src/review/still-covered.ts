// SPDX-License-Identifier: AGPL-3.0-only
//
// The second look at a review's cover, shared by its lock (`reviews.ts`), its read and its
// media's uploads and scans.

import type { TenantQuery } from '../tenancy/database.ts';
import { COVERED, EFFECTIVE_AT, coveringParameters, type Covering } from '../site/covering.ts';

/**
 * Whether the caller's grant still covers the review at its holder, in a statement of its own.
 * Asked after a read's last part or a lock wait, so a grant revoked or expired meanwhile covers
 * nothing.
 */
export async function stillCovered(
  tx: TenantQuery,
  covering: Covering,
  reviewId: string,
): Promise<boolean> {
  const rows = await tx.query<{ readonly id: string }>(
    `${EFFECTIVE_AT}
     select c.id from public.reviews c
      where c.business_id = $1 and c.id = $6::uuid and ${COVERED}`,
    [tx.businessId, ...coveringParameters(covering), reviewId],
  );
  return rows.length > 0;
}
