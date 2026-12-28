// SPDX-License-Identifier: AGPL-3.0-only
import type { ReactElement } from 'react';
import type { TaskTimer, TimerState } from './task-timer.ts';

export function TimerNotice(props: {
  readonly timer: TaskTimer | null;
  readonly state: TimerState;
}): ReactElement | null {
  const { timer, state } = props;
  const attempt = state.attempt;
  const replaced =
    attempt === null &&
    state.replacedBy !== undefined &&
    state.binding?.running?.entryId === state.replacedBy;
  if (attempt === null && !replaced && state.durability !== 'memory-only') return null;
  return (
    <span role="status" data-task-timer-notice>
      {state.durability === 'memory-only' ? (
        <span data-timer-custody>
          Timer recovery is only in this tab. Reload may show an older recovery.
        </span>
      ) : null}
      {replaced ? (
        <span data-timer-replaced>
          Timer change refused: that timer had already ended. A newer one is running, and Stop ends
          it.
        </span>
      ) : null}
      {attempt === null || timer === null ? null : (
        <TimerAttempt
          timer={timer}
          attempt={attempt}
          retryAllowed={state.stopDenied !== true || attempt.status === 'unknown'}
        />
      )}
    </span>
  );
}

const TIMER_WORDS = {
  pending: 'Saving timer…',
  unknown: 'Timer outcome unknown: ',
  refused: 'Timer change refused: ',
  abandoned: 'This change was let go, but this browser could not clear its saved copy yet.',
} as const;

/** A let-go attempt offers only clearing its saved copy; a refused unknown may be let go. */
function TimerAttempt(props: {
  readonly timer: TaskTimer;
  readonly attempt: NonNullable<TimerState['attempt']>;
  readonly retryAllowed: boolean;
}): ReactElement {
  const { timer, attempt } = props;
  const dismiss =
    attempt.status === 'refused'
      ? 'Dismiss refusal'
      : attempt.status === 'abandoned'
        ? 'Clear saved copy'
        : attempt.status === 'unknown' && attempt.refusal
          ? 'Stop waiting for this change'
          : null;
  return (
    <>
      {TIMER_WORDS[attempt.status]}
      {attempt.status === 'unknown' || attempt.status === 'refused' ? attempt.because : null}
      {props.retryAllowed && (attempt.status === 'unknown' || attempt.status === 'refused') ? (
        <button
          className="btn btn--secondary"
          type="button"
          data-task-timer-retry
          onClick={() => timer.retry()}
        >
          Retry
        </button>
      ) : null}
      {dismiss === null ? null : (
        <button className="btn btn--secondary" type="button" onClick={() => timer.dismiss()}>
          {dismiss}
        </button>
      )}
    </>
  );
}
