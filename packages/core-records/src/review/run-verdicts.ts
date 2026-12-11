// SPDX-License-Identifier: AGPL-3.0-only

import type { TenantQuery } from '../tenancy/database.ts';
import { delegatingSubjects, type Delegation } from '../authority/delegations.ts';
import { coveredAt } from '../site/covering.ts';
import { holdTaskLease, type LeaseAt, type ObservedRefusal } from '../site/task-lease.ts';
import { taskOfRevision } from './pins.ts';
import { lockCoveredReview } from './reviews.ts';
import { latestRevision, type DecidableRevision } from './decisions.ts';

export type RunReviewRefusal = ObservedRefusal | 'VERSION_STALE' | 'SCOPE_NOT_GRANTED';
export type HeldRunReview =
  | {
      readonly ok: true;
      readonly reviewId: string;
      readonly revision: DecidableRevision;
    }
  | { readonly ok: false; readonly code: RunReviewRefusal };

/** Bind the authenticated delegation to its lease, then hold the revision and its live grants. */
export async function holdRunReview(
  tx: TenantQuery,
  at: LeaseAt,
  delegation: Delegation,
  revisionId: string,
  digest: string,
): Promise<HeldRunReview> {
  if (
    delegation.purpose !== 'astra_review' ||
    !delegation.collections.includes('review') ||
    !delegation.actions.includes('write')
  )
    return { ok: false, code: 'SCOPE_NOT_GRANTED' };
  const [sameLease] = await tx.query<{ readonly id: string }>(
    `select id from public.leases where business_id = $1 and id = $2 and delegation_id = $3`,
    [tx.businessId, at.leaseId, delegation.id],
  );
  if (sameLease === undefined) return { ok: false, code: 'LEASE_NOT_OWNED' };
  const covering = {
    subjects: await delegatingSubjects(tx, delegation),
    collection: 'review',
    action: 'write',
  };
  const held = await holdTaskLease(tx, at, async (taskId) => {
    const named = await taskOfRevision(tx, revisionId);
    if (named === undefined || named.taskId !== taskId) return;
    const review = await lockCoveredReview(tx, named.reviewId, covering);
    return review === undefined
      ? undefined
      : { review, revision: await latestRevision(tx, review.id) };
  });
  if (!held.ok) return held;
  const { review, revision } = held.subject;
  if (revision === undefined || revision.id !== revisionId || revision.digest !== digest) {
    return { ok: false, code: 'VERSION_STALE' };
  }
  if (revision.authorActorId === at.actorId || revision.delegationId === delegation.id) {
    return { ok: false, code: 'SCOPE_NOT_GRANTED' };
  }
  if (!(await coveredAt(tx, covering, review.partyId))) {
    return { ok: false, code: 'DELEGATION_NARROWED' };
  }
  return { ok: true, reviewId: review.id, revision };
}
