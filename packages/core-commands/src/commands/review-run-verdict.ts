// SPDX-License-Identifier: AGPL-3.0-only

import { holdRunReview, insertAstraReview, isUuid } from '../../../core-records/src/index.ts';
import type { Delegation, TenantQuery, RunReviewRefusal } from '../../../core-records/src/index.ts';
import type { AgentCall } from './agent-call.ts';
import { applied, refused, type JudgedLast, type Refused } from './outcome.ts';
import { refuseCommand, type CommandRefusal } from './refusal.ts';

const runRefusal = (code: RunReviewRefusal): CommandRefusal =>
  refuseCommand(
    code,
    [],
    [
      code === 'VERSION_STALE'
        ? 'Review the latest revision and its exact digest.'
        : 'Use an independent agent on a live astra_review delegation with review:write and its task lease.',
    ],
  );

/** Person-entered notes use record_astra_review; only the agent envelope writes run evidence. */
export function refusePersonRunReview(): Promise<Refused> {
  return Promise.resolve(refused(runRefusal('SCOPE_NOT_GRANTED')));
}

const reviewText = (value: unknown, limit: number): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= limit;

export async function recordRunReview(
  tx: TenantQuery,
  { session, request }: AgentCall,
  _operands: object,
  delegation: Delegation,
): Promise<JudgedLast> {
  const { leaseId, fence, revisionId, digest, verdict, review } = request;
  if (!isUuid(leaseId) || !Number.isSafeInteger(fence))
    return refused(runRefusal('LEASE_NOT_OWNED'));
  if (!isUuid(revisionId)) return refused(runRefusal('NOT_FOUND'));
  if (
    !reviewText(digest, 200) ||
    (verdict !== 'approve' && verdict !== 'changes_requested') ||
    !reviewText(review, 20_000)
  ) {
    return refused(
      refuseCommand(
        'FIELD_VALUE_INVALID',
        ['digest', 'verdict', 'review'],
        [
          'Send the exact digest, approve or changes_requested, and 1 to 20,000 characters of review.',
        ],
      ),
    );
  }
  const at = { leaseId: leaseId.toLowerCase(), fence: Number(fence), actorId: session.actorId };
  const named = revisionId.toLowerCase();
  const held = await holdRunReview(tx, at, delegation, named, digest);
  if (!held.ok) return refused(runRefusal(held.code));
  const id = await insertAstraReview(tx, {
    reviewId: held.reviewId,
    revision: held.revision,
    verdict,
    review,
    writer: { actorId: session.actorId, personId: delegation.delegatePersonId },
    run: { leaseId: at.leaseId, fence: at.fence, delegationId: delegation.id },
  });
  return {
    ...applied(held.reviewId, null, {
      astraReviewId: id,
      reviewId: held.reviewId,
      revisionId: named,
      verdict,
    }),
    lastCheck: async () => {
      const still = await holdRunReview(tx, at, delegation, named, digest);
      return still.ok ? undefined : runRefusal(still.code);
    },
  };
}
