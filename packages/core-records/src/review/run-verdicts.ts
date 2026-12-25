// SPDX-License-Identifier: AGPL-3.0-only

import type { TenantQuery } from '../tenancy/database.ts';
import { delegatingSubjects, type Delegation } from '../authority/delegations.ts';
import type { Subject } from '../authority/grants.ts';
import { coveredAt } from '../site/covering.ts';
import { holdTaskLease, type LeaseAt, type ObservedRefusal } from '../site/task-lease.ts';
import { taskOfRevision } from './pins.ts';
import { lockReviewOnLiveTask } from './live-task-review.ts';
import { latestRevision, type DecidableRevision } from './decisions.ts';

export type RunReviewRefusal = ObservedRefusal | 'VERSION_STALE' | 'SCOPE_NOT_GRANTED';
export type HeldRunReview =
  | {
      readonly ok: true;
      readonly reviewId: string;
      readonly revision: DecidableRevision;
    }
  | { readonly ok: false; readonly code: RunReviewRefusal };

/**
 * Share-lock, in id order and in one statement, every write grant `subjects` hold on
 * `collections`, with the grants each descends from. The review's hold and the lease's
 * (`holdTaskLease`) each take a part of these later, after the task; `access.end` takes them all
 * before it. Held here first, neither can wait on the other (#3822).
 */
async function holdWriteGrants(
  tx: TenantQuery,
  subjects: readonly Subject[],
  collections: readonly string[],
): Promise<void> {
  await tx.query(
    `with recursive chain as (
       select g.id, g.parent_grant_id from public.grants g
        where g.business_id = $1 and g.collection = any($2::text[]) and g.action = 'write'
          and exists (select 1 from unnest($3::text[], $4::uuid[]) as s (kind, id)
                       where s.kind = g.subject_kind and s.id = g.subject_id)
       union
       select p.id, p.parent_grant_id from public.grants p
         join chain c on p.id = c.parent_grant_id
        where p.business_id = $1
     )
     select g.id from public.grants g
      where g.business_id = $1 and g.id in (select id from chain)
      order by g.id
      for share`,
    [
      tx.businessId,
      collections,
      subjects.map((subject) => subject.kind),
      subjects.map((subject) => subject.id),
    ],
  );
}

/**
 * Bind the authenticated delegation to its lease, then hold the revision and its live grants.
 * A review whose task is in the trash is not found (#3822).
 */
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
  await holdWriteGrants(tx, covering.subjects, delegation.collections);
  const held = await holdTaskLease(tx, at, async (taskId) => {
    const named = await taskOfRevision(tx, revisionId);
    if (named === undefined || named.taskId !== taskId) return;
    const review = await lockReviewOnLiveTask(tx, named.reviewId, covering);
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
