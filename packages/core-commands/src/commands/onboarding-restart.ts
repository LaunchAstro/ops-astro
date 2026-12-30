// SPDX-License-Identifier: AGPL-3.0-only
//
// `onboarding.restart` (#4239): a person sets an onboarding that stopped after two failures going
// again, by naming the stopped step's task. It asks what a step result asks, under the same locks.

import {
  deriveSource,
  isUuid,
  lockStepOfTask,
  raiseStepMoves,
  restartStep,
  writeComment,
  type TenantQuery,
} from '../../../core-records/src/index.ts';
import type { CommandContext } from './context.ts';
import { grantsStillHold } from './onboarding-authority.ts';
import { applied, refused, type HandlerOutcome, type Refused } from './outcome.ts';
import { refuseCommand, refuseNotFound } from './refusal.ts';

/** Said on the step's task under the name of who restarted it; never the step's result, which stays. */
const RESTARTED_REPORT = 'Onboarding restarted. This step is ready to try again.';

const notStopped = (state: string, fix: string): HandlerOutcome =>
  refused(refuseCommand('TRANSITION_NOT_PERMITTED', [`state=${state}`], [fix]));

/** The task named and the comment type a restart is told in, or the refusal, before any lock. */
function parseRestart(
  context: CommandContext,
  recordId: unknown,
): { readonly recordId: string; readonly commentTypeId: string } | Refused {
  if (typeof recordId !== 'string') {
    return refused(
      refuseCommand(
        'FIELD_VALUE_INVALID',
        ['recordId'],
        ['Send recordId as the id of the stopped step’s task.'],
      ),
    );
  }
  if (!isUuid(recordId)) return refused(refuseNotFound());
  const commentTypeId = context.spine.taskCommentTypeId;
  if (commentTypeId === undefined) {
    return refused(
      refuseCommand(
        'DEPENDENCY_NOT_LANDED',
        ['task_comment'],
        ['This business has no comment record type installed, so a restart cannot be recorded.'],
      ),
    );
  }
  return { recordId: recordId.toLowerCase(), commentTypeId };
}

/**
 * The stopped step is ready with no failures against it, the onboarding runs, and every step
 * that is ready is parked with its owner again, since the stop withdrew their items.
 */
export async function restartOnboarding(
  tx: TenantQuery,
  context: CommandContext,
  request: { readonly recordId: string },
): Promise<HandlerOutcome> {
  const parsed = parseRestart(context, request.recordId);
  if ('refusal' in parsed) return parsed;
  // Held before the lock and asked again under it, as a result's authority is.
  const stillHolds = await grantsStillHold(tx, context.session);
  const found = await lockStepOfTask(tx, parsed.recordId);
  if (found === undefined) return refused(refuseNotFound());
  const { step, siblings, clientId, onboardingState } = found;
  const lost = await stillHolds({ clientId, taskId: step.taskId });
  if (lost !== undefined) return refused(lost);
  if (onboardingState !== 'stopped') {
    return notStopped(onboardingState, 'Only an onboarding that stopped is restarted.');
  }
  if (step.state !== 'stopped') {
    return notStopped(step.state, 'Name the task of the step that stopped the onboarding.');
  }
  await writeComment(tx, parsed.commentTypeId, {
    taskId: step.taskId,
    authorActorId: context.session.actorId,
    commentType: 'system',
    audience: 'internal',
    source: deriveSource('person', context.entryPoint),
    onBehalfOfPersonId: null,
    body: RESTARTED_REPORT,
  });
  await restartStep(tx, step);
  const ready = siblings.filter((one) => one.state === 'ready' || one.key === step.key);
  const keys = ready.map((one) => one.key);
  await raiseStepMoves(tx, step.onboardingId, keys);
  return applied(step.taskId, null, { step: step.key, ready: keys });
}
