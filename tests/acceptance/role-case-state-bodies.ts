// SPDX-License-Identifier: AGPL-3.0-only
//
// The positive bodies for `task.start` and `task.set_state`, beside the rest of
// the recipes in `role-case-positive-body.ts`. A state id is the business's
// own, so each reads a fresh task's own states; and a new task starts Active
// since #2582, where `task.start` has nothing to change (#2631).

import type { BodyContext, Prepared } from './role-case-bodies.ts';

type StateContext = Pick<BodyContext, 'freshTask' | 'asPerson'>;

interface StateView {
  readonly id: string;
  readonly machineCategory: string;
}

/** A fresh task, the state it is in and its business's states, off its own `task.read`. */
async function withStates(context: StateContext, title: string) {
  const task = await context.freshTask(title);
  const read = await context.asPerson('task.read', { recordId: task.id });
  const current = (read.body['task'] as { state: StateView | null }).state;
  const states = read.body['states'] as readonly StateView[];
  return { task, current, states };
}

/**
 * `task.start`: a fresh task moved to an unstarted state of its own business,
 * then started from there. `task.set_state`: a fresh task moved to the first
 * of its states it is not in that is not completed (only `task.complete`
 * reaches those). Either way the move is a real one, whatever a new task
 * starts in; with no such state the recipe says so rather than send a bad body.
 */
export async function stateBody(
  name: 'task.start' | 'task.set_state',
  context: StateContext,
): Promise<Prepared> {
  if (name === 'task.set_state') {
    const { task, current, states } = await withStates(context, 'a task to move to another state');
    const other = states.find(
      (state) => state.machineCategory !== 'completed' && state.id !== current?.id,
    );
    if (other === undefined) return { exception: 'task.read names no other open state' };
    return { body: { recordId: task.id, expectedRevision: task.revision, stateId: other.id } };
  }
  const { task, current, states } = await withStates(context, 'a task to start');
  const unstarted = states.find((state) => state.machineCategory === 'unstarted');
  if (unstarted === undefined) return { exception: 'task.read names no unstarted state' };
  if (unstarted.id === current?.id) {
    return { body: { recordId: task.id, expectedRevision: task.revision } };
  }
  const moved = await context.asPerson('task.set_state', {
    recordId: task.id,
    expectedRevision: task.revision,
    stateId: unstarted.id,
  });
  if (moved.code !== 'ok') return { exception: `task.set_state to unstarted: ${moved.code}` };
  return { body: { recordId: task.id, expectedRevision: Number(moved.body['revision']) } };
}
