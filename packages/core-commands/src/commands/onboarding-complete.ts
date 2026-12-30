// SPDX-License-Identifier: AGPL-3.0-only
//
// A done step completes its task (#4240), through the one completion transition and with all it
// asks: no approval open on the task, and its unfinished subtasks archived beside it.

import type { TenantQuery } from '../../../core-records/src/index.ts';
import type { CommandContext } from './context.ts';
import type { StepAsked } from './onboarding-authority.ts';
import { refused, type CarriedWrite, type Refused } from './outcome.ts';
import { lockTask } from './prepare.ts';
import { refuseNotFound } from './refusal.ts';
import { setState } from './tasks-state.ts';

/** The change under the name of the transition it went through. */
const asCompletion = (one: CarriedWrite): CarriedWrite => ({ ...one, as: 'task.complete' });

/**
 * What the completion changed, each named as `task.complete` so the task's own history says who
 * completed it; or the refusal, before anything is written. A task that is completed already is
 * left as it is. The caller holds the step's lock, and this task's with it.
 *
 * A ticked task that an agent holds goes to Needs review first, for a person to confirm the work
 * (MP-4-15). A person who writes the step's result is that review, so the transition is handed the
 * task without its agent and completes it; the task as stored keeps the agent.
 *
 * The step's own task is asked at the step's client, where its result was: a holder of one client
 * records that client's steps, and a client's grant reaches a task by its own id for reading only.
 * Its unfinished subtasks are asked one by one as `task.complete` asks them.
 */
export async function completeStepTask(
  tx: TenantQuery,
  context: CommandContext,
  { clientId, taskId }: StepAsked,
): Promise<readonly CarriedWrite[] | Refused> {
  const { spine } = context;
  const target = await lockTask(tx, spine.taskTypeId, taskId);
  if (target === undefined) return refused(refuseNotFound());
  const now = spine.states.find((state) => state.id === target.data['state']);
  if (now?.machineCategory === 'completed') return [];
  const { agent: _reviewed, ...data } = target.data;
  const askedAt = { kind: 'party', id: clientId } as const;
  const onStep = { ...context, target: { ...target, data }, askedAt };
  const moved = await setState(tx, onStep, 'completed');
  if ('refusal' in moved) return moved;
  const { fieldChanges, carried = [] } = moved;
  const own = { recordId: taskId, ...(fieldChanges === undefined ? {} : { fieldChanges }) };
  return [own, ...carried].map((one) => asCompletion(one));
}
