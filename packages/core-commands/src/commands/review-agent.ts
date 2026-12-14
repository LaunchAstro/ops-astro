// SPDX-License-Identifier: AGPL-3.0-only
//
// C35's rows in the agent operation table (#2011, #2103), spread into `AGENT_OPERATIONS` with
// that table's own closure, kept apart for its line cap. The open and the capture ask are
// `record` rows checked on the task their body names (`reviewTaskOf`), so a delegation reaches
// them only when it carries `review:write` and was minted for that task. Only a dedicated
// `astra_review` pickup carries `review`. The agent writes for its delegating person, on the grants the delegation
// draws on, and both those grants and the delegation are asked again after the write's last
// lock wait (`review-commands.ts`). An agent credential reaches both through the person
// envelope with its ticked keys (API-2). The claim, the land and the pin carry (#2075) are
// the worker's, asked of the lease's task and served under the delegation `authorise`
// resolved, as `task.check` is.
// A pin (#2012) is a `record` row: `review:comment` on the delegation's own task, served on
// that task alone (`review-pin.ts`).
// A change request's filing (#2016) is a `record` row that is refused CLIENT_MODEL_USE_OFF
// (`review-change.ts`); its decision has no row, as the surface never offers it to an agent.
// The worker's `review.make_change_task` (#2117) is a lease row: `task:write` on the leased task.

import {
  delegatingSubjects,
  isUuid,
  REVIEW_COLLECTION,
  taskOfRevision,
} from '../../../core-records/src/index.ts';
import type { Delegation, TenantQuery } from '../../../core-records/src/index.ts';
import type { AgentCall, AgentRequest, NoOperands } from './agent-call.ts';
import type { JudgedLast } from './outcome.ts';
import { serveDelegated } from './agent-last-check.ts';
import { claimCapture, landCapture } from './review-captures.ts';
import {
  askReviewCaptureAs,
  openReviewAs,
  type ReviewActing,
  type ReviewCapture,
  type ReviewOpen,
} from './review-commands.ts';
import { carryPins } from './review-carry.ts';
import { PIN_COMMENT } from './review-pin.ts';
import { PROPOSE_CHANGE } from './review-change.ts';
import { recordRunReview } from './review-run-verdict.ts';
import { MAKE_CHANGE_TASK } from './review-change-task.ts';

/** A review row: checked on the task its body names, and served under that delegation. */
export interface ReviewAgentRow {
  readonly authority: 'record';
  readonly subjectTask: 'review';
  readonly replay: 'reauthorise';
  readonly operands: () => NoOperands;
  readonly serve: (
    tx: TenantQuery,
    call: AgentCall,
    operands: NoOperands,
    delegation: Delegation,
  ) => Promise<JudgedLast>;
}

/**
 * The task a review body names: the open's `taskId`, or the task of the capture's revision's
 * review, read in this business. Never a `recordId`, so a stray one steers nothing. A review's
 * task and a revision's review are never updated (20261028140000), so the task read here is
 * the one the write lands on.
 */
export async function reviewTaskOf(
  tx: TenantQuery,
  request: AgentRequest,
): Promise<string | undefined> {
  if (request.command === 'review.open') {
    const taskId = request['taskId'];
    return typeof taskId === 'string' ? taskId.toLowerCase() : undefined;
  }
  const revisionId = request['revisionId'];
  return isUuid(revisionId)
    ? (await taskOfRevision(tx, revisionId.toLowerCase()))?.taskId
    : undefined;
}

/** The agent writing for its delegating person, on the grants the delegation draws on. */
const agentActing = async (
  tx: TenantQuery,
  agentActorId: string,
  delegation: Delegation,
): Promise<ReviewActing> => ({
  covering: {
    subjects: await delegatingSubjects(tx, delegation),
    collection: REVIEW_COLLECTION,
    action: 'write',
  },
  writer: {
    actorId: agentActorId,
    personId: delegation.delegatePersonId,
    delegationId: delegation.id,
  },
});

// The envelope has parsed the body against its surface row before `serve` (`agent-envelope.ts`).
const OPEN: ReviewAgentRow = {
  authority: 'record',
  subjectTask: 'review',
  replay: 'reauthorise',
  operands: () => ({}),
  serve: serveDelegated(
    async (tx, { session, request }, _operands, delegation) =>
      await openReviewAs(
        tx,
        await agentActing(tx, session.actorId, delegation),
        request as unknown as ReviewOpen,
      ),
  ),
};

const CAPTURE: ReviewAgentRow = {
  ...OPEN,
  serve: serveDelegated(
    async (tx, { session, request }, _operands, delegation) =>
      await askReviewCaptureAs(
        tx,
        await agentActing(tx, session.actorId, delegation),
        request as unknown as ReviewCapture,
      ),
  ),
};

/** A worker's row: the lease the body names is the task the check asks of. */
export interface UnderLease {
  readonly authority: 'record';
  readonly subjectTask: 'lease';
  readonly replay: 'reauthorise';
  readonly operands: () => NoOperands;
  readonly serve: (
    tx: TenantQuery,
    call: AgentCall,
    operands: NoOperands,
    delegation: Delegation,
  ) => Promise<JudgedLast>;
}

const underLease = (
  serve: typeof claimCapture | typeof landCapture | typeof carryPins,
): UnderLease => ({
  authority: 'record',
  subjectTask: 'lease',
  replay: 'reauthorise',
  operands: () => ({}),
  serve: serveDelegated(
    async (tx, { session, request }, _, delegation) =>
      await serve(
        tx,
        {
          leaseId: request['leaseId'],
          fence: request['fence'],
          revisionId: request['revisionId'],
          width: request['width'],
          picture: request['picture'],
          observation: request['observation'],
          operationId: request['operationId'],
        },
        { claimant: 'agent', holderActorId: session.actorId, delegation },
      ),
  ),
});

type ReviewAgentName =
  | 'review.open'
  | 'review.capture'
  | 'review.capture_claim'
  | 'review.capture_land'
  | 'review.carry_pins'
  | 'review.pin_comment'
  | 'review.propose_change'
  | 'review.record_run_review'
  | 'review.make_change_task';

type JudgedRow<R> = Omit<R, 'serve'> & { readonly serve: ReviewAgentRow['serve'] };
const PIN_ROW: JudgedRow<typeof PIN_COMMENT> = {
  ...PIN_COMMENT,
  serve: serveDelegated(PIN_COMMENT.serve),
};
const CHANGE_ROW: JudgedRow<typeof PROPOSE_CHANGE> = {
  ...PROPOSE_CHANGE,
  serve: serveDelegated(PROPOSE_CHANGE.serve),
};
const RUN_REVIEW: UnderLease = {
  authority: 'record',
  subjectTask: 'lease',
  replay: 'reauthorise',
  operands: () => ({}),
  serve: serveDelegated(recordRunReview),
};

const CHANGE_TASK_ROW: JudgedRow<typeof MAKE_CHANGE_TASK> = {
  ...MAKE_CHANGE_TASK,
  serve: serveDelegated(MAKE_CHANGE_TASK.serve),
};

export const reviewAgentRows = <T>(
  close: (
    typed:
      ReviewAgentRow | UnderLease | typeof PIN_ROW | typeof CHANGE_ROW | typeof CHANGE_TASK_ROW,
  ) => T,
): readonly (readonly [ReviewAgentName, T])[] => [
  ['review.record_run_review', close(RUN_REVIEW)],
  ['review.open', close(OPEN)],
  ['review.capture', close(CAPTURE)],
  ['review.capture_claim', close(underLease(claimCapture))],
  ['review.capture_land', close(underLease(landCapture))],
  ['review.carry_pins', close(underLease(carryPins))],
  ['review.pin_comment', close(PIN_ROW)],
  ['review.propose_change', close(CHANGE_ROW)],
  ['review.make_change_task', close(CHANGE_TASK_ROW)],
];
