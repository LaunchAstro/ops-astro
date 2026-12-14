// SPDX-License-Identifier: AGPL-3.0-only
//
// C35-X's records (#2014, the version half; migration 20261115113000): the one review
// decision, bound to its revision's exact digest, and Astra's review of a revision. Both are
// written by a caller holding the review's row lock (`lockCoveredReview`), the lock a new
// revision is numbered under, so the latest revision and Astra's latest word on it read
// here cannot move before the write commits. Neither record is ever changed.

import { randomUUID } from 'node:crypto';
import type { TenantQuery } from '../tenancy/database.ts';

/** The review's latest revision and its author: the person it was written by or for. */
export interface DecidableRevision {
  readonly id: string;
  readonly digest: string;
  readonly authorPersonId: string;
  readonly authorActorId: string;
  readonly delegationId: string | null;
}

export interface DecisionView {
  readonly response: 'approve';
  readonly digest: string;
  readonly decidedByPersonId: string;
  readonly singleOperatorSelfApproval: boolean;
  readonly decidedAt: string;
}

/** The locked review's latest revision, or undefined for a review with none. */
export async function latestRevision(
  tx: TenantQuery,
  reviewId: string,
): Promise<DecidableRevision | undefined> {
  const [row] = await tx.query<{
    readonly id: string;
    readonly digest: string;
    readonly created_by_person_id: string;
    readonly created_by_actor_id: string;
    readonly delegation_id: string | null;
  }>(
    `select id, digest, created_by_person_id, created_by_actor_id, delegation_id from public.review_revisions
      where business_id = $1 and review_id = $2 order by number desc limit 1`,
    [tx.businessId, reviewId],
  );
  return row === undefined
    ? undefined
    : {
        id: row.id,
        digest: row.digest,
        authorPersonId: row.created_by_person_id,
        authorActorId: row.created_by_actor_id,
        delegationId: row.delegation_id,
      };
}

/**
 * An independent agent approval of this exact digest, with no later refusal from any writer.
 * Personal approvals do not unlock the gate or override a refusal.
 * Hold the reviewer's delegation against revocation until the decision commits.
 * Normal settlement or expiry preserves the verdict of a completed run.
 */
export async function astraApproves(
  tx: TenantQuery,
  revision: Pick<DecidableRevision, 'id' | 'digest'>,
): Promise<boolean> {
  const [row] = await tx.query<{ readonly approved: boolean }>(
    `select exists (
       select 1 from public.review_astra_reviews r
        join public.delegations d on d.business_id = r.business_id and d.id = r.delegation_id
        where r.business_id = $1 and r.revision_id = $2 and r.digest = $3
          and d.revoked_at is null and r.verdict = 'approve'
          and not exists (
            select 1 from public.review_astra_reviews later
             where later.business_id = r.business_id and later.revision_id = r.revision_id
               and later.digest = r.digest and later.verdict = 'changes_requested'
               and (later.created_at, later.id) > (r.created_at, r.id)
          )
        for share of d
     ) as approved`,
    [tx.businessId, revision.id, revision.digest],
  );
  return row?.approved === true;
}

interface Writer {
  readonly actorId: string;
  readonly personId: string;
}

/** Record a person note or an authenticated run verdict on the locked latest revision. */
export async function insertAstraReview(
  tx: TenantQuery,
  input: {
    readonly reviewId: string;
    readonly revision: DecidableRevision;
    readonly verdict: 'approve' | 'changes_requested';
    readonly review: string;
    readonly writer: Writer;
    readonly run?: {
      readonly leaseId: string;
      readonly fence: number;
      readonly delegationId: string;
    };
  },
): Promise<string> {
  const id = randomUUID();
  await tx.query(
    `insert into public.review_astra_reviews
       (business_id, id, review_id, revision_id, digest, verdict, review,
        recorded_by_actor_id, recorded_by_person_id, lease_id, lease_fence, delegation_id)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
    [
      tx.businessId,
      id,
      input.reviewId,
      input.revision.id,
      input.revision.digest,
      input.verdict,
      input.review,
      input.writer.actorId,
      input.writer.personId,
      input.run?.leaseId ?? null,
      input.run?.fence ?? null,
      input.run?.delegationId ?? null,
    ],
  );
  return id;
}

/**
 * Approve the locked review's latest revision on its digest, with the single-operator mark
 * when the decider is its author; its id, or undefined when the revision is approved already.
 */
export async function insertApproval(
  tx: TenantQuery,
  input: {
    readonly reviewId: string;
    readonly revision: DecidableRevision;
    readonly writer: Writer;
    readonly selfApproval: boolean;
  },
): Promise<string | undefined> {
  const rows = await tx.query<{ readonly id: string }>(
    `insert into public.review_decisions
       (business_id, id, review_id, revision_id, digest, response, author_person_id,
        decided_by_actor_id, decided_by_person_id, single_operator_self_approval)
     values ($1, $2, $3, $4, $5, 'approve', $6, $7, $8, $9)
     on conflict (business_id, revision_id) where response = 'approve' do nothing
     returning id`,
    [
      tx.businessId,
      randomUUID(),
      input.reviewId,
      input.revision.id,
      input.revision.digest,
      input.revision.authorPersonId,
      input.writer.actorId,
      input.writer.personId,
      input.selfApproval,
    ],
  );
  return rows[0]?.id;
}

/** Each of the review's decided revisions' decision, by revision; the caller judged the review. */
export async function decisionsOf(
  tx: TenantQuery,
  reviewId: string,
): Promise<ReadonlyMap<string, DecisionView>> {
  const rows = await tx.query<{
    readonly revision_id: string;
    readonly response: 'approve';
    readonly digest: string;
    readonly decided_by_person_id: string;
    readonly single_operator_self_approval: boolean;
    readonly decided_at: string;
  }>(
    `select revision_id, response, digest, decided_by_person_id, single_operator_self_approval,
            created_at::text as decided_at
       from public.review_decisions
      where business_id = $1 and review_id = $2 and response = 'approve'`,
    [tx.businessId, reviewId],
  );
  return new Map(
    rows.map((row) => [
      row.revision_id,
      {
        response: row.response,
        digest: row.digest,
        decidedByPersonId: row.decided_by_person_id,
        singleOperatorSelfApproval: row.single_operator_self_approval,
        decidedAt: row.decided_at,
      },
    ]),
  );
}
