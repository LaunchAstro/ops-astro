// SPDX-License-Identifier: AGPL-3.0-only
//
// A review locked for a write that only makes sense while its task is on the work surface
// (#3822): a decision on it, or on a change asked of it. The reviews list hides a review whose
// task is in the trash and `review.open` refuses that task, so these find no review there.

import type { TenantQuery } from '../tenancy/database.ts';
import type { Covering, GrantWait } from '../site/covering.ts';
import { holderOfTask, lockCoveredReview, type Review } from './reviews.ts';

/**
 * `lockCoveredReview`, once the review's task is held live. The task is share-locked before the
 * review, the order an open and a pin take: a bin under way is waited for and then seen, and one
 * that comes later waits for this write. A task in the trash, an absent review and one the
 * grant does not cover are one answer.
 */
export async function lockReviewOnLiveTask(
  tx: TenantQuery,
  id: string,
  covering: Covering,
  wait: GrantWait = 'wait',
): Promise<Review | undefined> {
  const [named] = await tx.query<{ readonly task_id: string }>(
    'select task_id from public.reviews where business_id = $1 and id = $2',
    [tx.businessId, id],
  );
  if (named === undefined || (await holderOfTask(tx, named.task_id)) === undefined) {
    return undefined;
  }
  return await lockCoveredReview(tx, id, covering, wait);
}
