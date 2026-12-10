// SPDX-License-Identifier: AGPL-3.0-only
//
// The person's own timer running elsewhere (#636), for `TaskTimer.recover`. A
// tab that never held the timer (a new tab, another device) learnt of it only
// from `task.read`, which is refused a person who lost read access to its task,
// and a Start refused because a timer runs named no task. `time.running`
// answers the timer by its entry's fields alone, so it binds by the task's id;
// the label comes from a task read afterwards, and a refusal leaves the id,
// which Stop still files with the exact entry.
import type { TimeRunningResult } from '../../../../../packages/core-wire/src/index.ts';
import type { OperationsClient } from '../../operations/client.ts';
import type { Failure, Settlement } from '../../records/use-command.ts';
import type { Attempt, TimerBinding, TimerState } from './task-timer-types.ts';

/** The timer `time.running` finds, bound by its ids alone; null when none runs or none is known. */
export async function runningElsewhere(client: OperationsClient): Promise<TimerBinding | null> {
  try {
    const answer = await client.read<TimeRunningResult>('time.running', {});
    const found = 'ok' in answer ? answer.value.running : null;
    if (found === null || found === undefined) return null;
    return {
      task: { id: found.taskId },
      running: { entryId: found.entryId, startedAt: found.startedAt },
    };
  } catch {
    return null;
  }
}

/** Nothing bound and nothing in flight: a refused attempt is the only one that may stand. */
export const unheld = (state: TimerState): boolean =>
  state.binding === null && (state.attempt?.status ?? 'refused') === 'refused';

/** A Start refused because the person's one timer already runs, wherever that is. */
export const refusedAsRunning = (attempt: Attempt, outcome: Settlement<unknown>): boolean =>
  attempt.command === 'time.start' &&
  outcome.kind === 'failed' &&
  outcome.refusal.code === 'TRANSITION_NOT_PERMITTED';

/** A refusal of an uncertain write cannot establish that the first attempt did nothing. */
export function refusedAttempt(attempt: Attempt, current: Attempt, outcome: Failure): Attempt {
  return {
    ...current,
    status: outcome.kind === 'unknown' || attempt.uncertain ? 'unknown' : 'refused',
    uncertain: attempt.uncertain || outcome.kind === 'unknown',
    refusal: outcome.kind !== 'unknown',
    because: outcome.because,
  };
}
