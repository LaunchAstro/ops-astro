// SPDX-License-Identifier: AGPL-3.0-only
//
// The person's own timer running elsewhere (#636), for `TaskTimer.recover`. A
// tab that never held the timer (a new tab, another device) learnt of it only
// from `task.read`, which is refused a person who lost read access to its task,
// and a Start refused because a timer runs named no task. `time.running`
// answers the timer by its entry's fields alone, so it binds by the task's id;
// the label comes from a task read afterwards, and a refusal leaves the id,
// which Stop still files with the exact entry.
//
// A Stop refused because its entry no longer runs (#1443: it was ended in another
// tab) asks the same question, so Start is offered only once nothing is known to run.
import type { TimeRunningResult } from '../../../../../packages/core-wire/src/index.ts';
import type { CommandOutcome, OperationsClient } from '../../operations/client.ts';
import { settle, type Failure, type Settlement } from '../../records/use-command.ts';
import type { Attempt, TimerBinding, TimerState } from './task-timer-types.ts';

/** The timer `time.running` finds, bound by its ids alone; null when none runs, undefined with no answer. */
export async function runningNow(
  client: OperationsClient,
): Promise<TimerBinding | null | undefined> {
  try {
    const answer = await client.read<TimeRunningResult>('time.running', {});
    if (!('ok' in answer)) return undefined;
    const found = answer.value.running;
    if (found === undefined || found === null) return found;
    return {
      task: { id: found.taskId },
      running: { entryId: found.entryId, startedAt: found.startedAt },
    };
  } catch {
    return undefined;
  }
}

/** A Stop the server refused because the entry it names is not running: it ended elsewhere. */
export const stopFoundNothing = (attempt: Attempt, outcome: Settlement<unknown>): boolean =>
  attempt.command === 'time.stop' &&
  outcome.kind === 'failed' &&
  outcome.refusal.code === 'NOT_FOUND';

/** Nothing bound and nothing in flight: a refused attempt is the only one that may stand. */
export const unheld = (state: TimerState): boolean =>
  state.binding === null && (state.attempt?.status ?? 'refused') === 'refused';

/** A Start refused because the person's one timer already runs, wherever that is. */
export const refusedAsRunning = (attempt: Attempt, outcome: Settlement<unknown>): boolean =>
  attempt.command === 'time.start' &&
  outcome.kind === 'failed' &&
  outcome.refusal.code === 'TRANSITION_NOT_PERMITTED';

/**
 * A refusal of an uncertain write cannot establish that the first attempt did nothing. A Stop that
 * found nothing is a known refusal and is said to be one; it keeps its own id for a retry.
 */
export function refusedAttempt(attempt: Attempt, current: Attempt, outcome: Failure): Attempt {
  const uncertain = attempt.uncertain || outcome.kind === 'unknown';
  return {
    ...current,
    status: uncertain ? 'unknown' : 'refused',
    uncertain,
    refusal: outcome.kind !== 'unknown',
    because: outcome.because,
    foundNothing: stopFoundNothing(attempt, outcome) ? true : undefined,
  };
}

/** A Start on this task that has not answered yet, so there is no entry to stop. */
export const startingOn = (attempt: Attempt | null, taskId: string): boolean =>
  attempt?.command === 'time.start' && attempt.status === 'pending' && attempt.task.id === taskId;

/** What the server said to this exact write; a call that broke is an outcome not known. */
export async function answerTo(
  client: OperationsClient,
  { command, payload, operationId }: Attempt,
): Promise<Settlement<CommandOutcome>> {
  try {
    return settle(await client.mutate(command, payload, { operationId }));
  } catch (error) {
    const because = error instanceof Error ? error.message : 'No answer came back.';
    return { kind: 'unknown', because };
  }
}

/** The entry a write's answer names, or null. */
export function entryIn(outcome: CommandOutcome): TimerBinding['running'] {
  const { entryId, startedAt } = outcome.detail ?? {};
  return typeof entryId === 'string' && typeof startedAt === 'string'
    ? { entryId, startedAt }
    : null;
}

/** What is bound once `attempt` applied: its own entry and no other's. */
export function settledBinding(
  binding: TimerBinding | null,
  attempt: Attempt,
  running: TimerBinding['running'],
): TimerBinding | null {
  if (attempt.command === 'time.stop') {
    return binding?.task.id === attempt.task.id &&
      (binding.running?.entryId ?? null) === attempt.entryId
      ? null
      : binding;
  }
  if (binding !== null && binding.running?.entryId !== running?.entryId) return binding;
  // Same-entry replay must not replace a checked label with ID-only recovery.
  return {
    task: binding?.task.id === attempt.task.id ? binding.task : attempt.task,
    running,
  };
}
