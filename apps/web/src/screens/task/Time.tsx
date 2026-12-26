// SPDX-License-Identifier: AGPL-3.0-only
//
// MP-4-6: the time section on the Team side (CS-4.1, CS-4.28 to CS-4.31).
//
// Everything drawn here is `task.read`'s `time`: the reader's own entries and running timer, and
// the task's total (RS-VAULT-9). Start and Stop drive the person's one timer through `time.start`
// and `time.stop`; the log box sends what was typed as `time.log` and the server parses it; a
// note edits inline by keyboard through `time.set_note`; an entry deletes through `time.delete`.
// After each, the page rereads rather than guessing the next state.
//
// `time.othersWorking` (owner decisions Q76, Q77) names the other people timing
// the task now: a staff reader is sent names alone and sees a working marker;
// an owner or admin is sent each start and sees it count up. The task's live
// topic rereads the page when someone starts or stops.

import { LATEST_TIME_ENTRIES } from './time-format.ts';
import { Totals, Fold, CompactTotals } from './TimeSummary.tsx';
import { Elapsed, TaskTimerButton, useTimerState } from './task-timer-context.tsx';
import { useState, type ReactElement } from 'react';
import type { TaskTimeView, TimeEntryView } from '../../../../../packages/core-wire/src/index.ts';
import type { OperationsClient } from '../../operations/client.ts';
import { useCommand } from '../../records/use-command.ts';
import { useHeldLogs } from './held-logs.ts';
import { useHoldTaskRead } from './held-operations.ts';
import { TimeEntries } from './TimeEntries.tsx';

function LogBox(props: {
  readonly taskId: string;
  readonly entries: readonly TimeEntryView[];
  readonly busy: boolean;
  readonly mint: () => string;
  readonly log: (duration: string, operationId: string, then: (kind: string) => void) => void;
}): ReactElement {
  const [typed, setTyped] = useState('');
  const [sent, setSent] = useState('');
  const held = useHeldLogs();
  // Words not sent yet outlive the reread a stored log or a dock change asks for (#3438).
  useHoldTaskRead(typed.trim() !== '' && typed.trim() !== sent);
  const send = (): void => {
    const duration = typed.trim();
    if (duration === '' || props.busy) return;
    setSent(duration);
    const hold = held.hold(props.taskId, duration, props.entries, props.mint);
    props.log(duration, hold.id, (kind) => {
      hold.settle(kind);
      if (kind !== 'unknown') setSent('');
      if (kind === 'ok') setTyped((now) => (now === typed ? '' : now));
    });
  };
  return (
    <div className="ttime__log">
      <input
        className="field__input"
        data-time-log
        aria-label="Log time"
        placeholder={'eg "1h 30m"'}
        value={typed}
        onChange={(event) => {
          held.typed(props.taskId, props.entries);
          setTyped(event.target.value);
        }}
        onKeyDown={(event) => {
          if (event.key !== 'Enter') return;
          event.preventDefault();
          send();
        }}
      />
      <button type="button" className="btn" data-time-log-add disabled={props.busy} onClick={send}>
        Log
      </button>
    </div>
  );
}

function timerTask(props: {
  readonly taskId: string;
  readonly taskKey?: string;
  readonly taskTitle?: string | null;
}) {
  return {
    id: props.taskId,
    ...(props.taskKey === undefined ? {} : { key: props.taskKey }),
    ...(props.taskTitle === undefined ? {} : { title: props.taskTitle }),
  };
}

interface TimeLogProps {
  readonly compact?: boolean;
  readonly client: OperationsClient;
  readonly taskId: string;
  readonly taskKey?: string;
  readonly taskTitle?: string | null;
  readonly time: TaskTimeView;
  readonly estimateMinutes: number | null;
  readonly showAll: boolean;
  readonly onShowAll: (value: boolean) => void;
  readonly onChanged: () => void;
}

export function TimeLog(props: TimeLogProps): ReactElement {
  const { client, taskId, time } = props;
  const { busy, because, run, log } = useTimeLogging(props);
  const shown = shownEntries(props);
  return (
    <div className="sb__steplist" data-time-log-section>
      {props.compact === true ? null : (
        <Totals total={time.totalMinutes} estimate={props.estimateMinutes} />
      )}
      <TimeControls
        task={timerTask(props)}
        summary={
          props.compact === true ? (
            <CompactTotals
              total={time.totalMinutes}
              estimate={props.estimateMinutes}
              open={props.showAll}
              onOpen={props.onShowAll}
            />
          ) : undefined
        }
        busy={busy}
        taskId={taskId}
        entries={time.entries}
        mint={() => client.newOperationId()}
        log={log}
      />
      <OthersWorking others={time.othersWorking} />
      <TimeEntries
        entries={shown}
        busy={busy}
        run={run}
        client={client}
        onChanged={props.onChanged}
      />
      {props.compact === true ? null : (
        <Fold count={time.entries.length} open={props.showAll} onOpen={props.onShowAll} />
      )}
      {because === null ? null : (
        <p className="field__error" role="alert">
          {because}
        </p>
      )}
    </div>
  );
}

/** Who else is timing this task now: a count-up where the answer carries a start. */
function OthersWorking(props: {
  readonly others: TaskTimeView['othersWorking'];
}): ReactElement | null {
  if (props.others === undefined || props.others.length === 0) return null;
  return (
    <ul className="ttime__controls" data-others-working aria-label="Working on this now">
      {props.others.map((other) => (
        <li
          key={other.person.personId}
          className="ttime__logging"
          data-other-working={other.person.personId}
        >
          <span className="ttime__label">{other.person.name}</span>
          {other.startedAt === undefined ? (
            <span data-working-marker>Working now</span>
          ) : (
            <Elapsed startedAt={other.startedAt} className="ttime__clock" clock="other" />
          )}
        </li>
      ))}
    </ul>
  );
}

function TimeControls(props: {
  readonly summary?: ReactElement | undefined;
  readonly task: ReturnType<typeof timerTask>;
  readonly busy: boolean;
  readonly taskId: string;
  readonly entries: readonly TimeEntryView[];
  readonly mint: () => string;
  readonly log: (duration: string, operationId: string, done: (kind: string) => void) => void;
}): ReactElement {
  const { busy, taskId, log } = props;
  // While the timer runs on this task, a live clock stands where Log time was:
  // no manual logging until it stops. The box stays mounted, hidden, so words
  // typed before the start are still there after the stop.
  const binding = useTimerState().state.binding;
  const running = binding?.task.id === taskId ? binding.running : null;
  return (
    <div className="ttime__controls">
      <div className="ttime__timer">
        <span className="ttime__label">Timer</span>
        <TaskTimerButton task={props.task} busy={busy} />
      </div>
      <div className="ttime__logging" hidden={running !== null}>
        <span className="ttime__label">Log time</span>
        <LogBox
          key={taskId}
          taskId={taskId}
          entries={props.entries}
          busy={busy}
          mint={props.mint}
          log={log}
        />
      </div>
      {running === null ? null : (
        <div className="ttime__logging">
          <span className="ttime__label">Running</span>
          <Elapsed startedAt={running.startedAt} className="ttime__clock" clock="panel" />
        </div>
      )}
      {props.summary}
    </div>
  );
}

function useTimeLogging(props: TimeLogProps) {
  const { client, taskId } = props;
  const { busy, because, run } = useCommand();
  const after = (done?: (kind: string) => void) => (settlement: { readonly kind: string }) => {
    done?.(settlement.kind);
    if (settlement.kind === 'ok') props.onChanged();
  };
  const log = (duration: string, operationId: string, done: (kind: string) => void): void =>
    run(() => client.mutate('time.log', { taskId, duration }, { operationId }), after(done));
  return { busy, because, run, log };
}

function shownEntries(props: TimeLogProps) {
  return props.compact === true
    ? props.showAll
      ? props.time.entries
      : []
    : props.showAll
      ? props.time.entries
      : props.time.entries.slice(0, LATEST_TIME_ENTRIES);
}
