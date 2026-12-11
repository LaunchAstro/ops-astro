// SPDX-License-Identifier: AGPL-3.0-only
import { useLiveRefresh } from '../../data/live-refresh.ts';
import { useRereadOn } from './reread-on.ts';
import { timerCustody } from './task-timer-custody.ts';
import type { StorageLike } from '../../session/storage-slot.ts';
import {
  Fragment,
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useSyncExternalStore,
  type ReactElement,
  type ReactNode,
} from 'react';
import { TaskTimerSelection } from './task-timer-selection.tsx';
import { Icon } from '@launchastro/ui';
import type { OperationsClient } from '../../operations/client.ts';
import { tabOwnerGeneration } from '../../session/token.ts';
import { TaskTimer, type TimerState, type TimerTask } from './task-timer.ts';
import { Elapsed, TimedTask, type TimerTaskDoor } from './task-timer-clock.tsx';

export { Elapsed, type TimerTaskDoor } from './task-timer-clock.tsx';

const Context = createContext<TaskTimer | null>(null);
export const useTaskTimer = (): TaskTimer | null => useContext(Context);

function useLiveTimerRefresh(
  props: Parameters<typeof TaskTimerProvider>[0],
  timer: TaskTimer,
  current: () => boolean,
): void {
  const refresh = (): void => {
    const held = timer.snapshot();
    const taskId = held.attempt?.task.id ?? held.binding?.task.id;
    const request = taskId === undefined ? timer.recover() : timer.read(taskId, current);
    // A read cannot settle a held write; failed recovery retains ID-only custody.
    void request.catch(() => {});
  };
  useEffect(() => {
    if (timer.snapshot().unavailable) refresh();
  }, [timer, props.client]);
  useLiveRefresh(props.client, props.grantKey, 'account', refresh, props.active !== false);
}

export function TaskTimerProvider(props: {
  readonly client: OperationsClient;
  readonly grantKey: string;
  readonly storage?: StorageLike | null;
  readonly active?: boolean;
  readonly children: ReactNode;
}): ReactElement {
  const tab = tabOwnerGeneration();
  const latest = useRef<object | null>(null);
  const owner = useMemo(() => ({ active: true }), [props.grantKey, tab]);
  latest.current = props.active === false ? null : owner;
  const timer = useMemo(
    () =>
      new TaskTimer(
        props.client,
        () => owner.active && latest.current === owner && tabOwnerGeneration() === tab,
        props.storage === undefined ? undefined : timerCustody(props.storage, props.grantKey),
      ),
    [owner],
  );
  timer.rebind(props.client);
  useEffect(() => {
    owner.active = true;
    return () => {
      owner.active = false;
    };
  }, [owner]);
  useLiveTimerRefresh(props, timer, () => owner.active && latest.current === owner);
  return (
    <Context.Provider value={props.active === false ? null : timer}>
      {props.children}
    </Context.Provider>
  );
}

/** Standalone screens share the same owner too; App provides the lasting instance. */
export function TaskTimerBoundary(props: {
  readonly client: OperationsClient;
  readonly grantKey: string;
  readonly children: ReactNode;
}): ReactElement {
  const timer = useTaskTimer();
  return timer === null ? <TaskTimerProvider {...props} /> : <>{props.children}</>;
}

export function timerScreen(
  owner: { readonly client: OperationsClient; readonly grantKey: string; readonly taskKey: string },
  children: ReactNode,
): ReactElement {
  return (
    <TaskTimerBoundary {...owner}>
      <Fragment key={`${owner.grantKey}\u0000${owner.taskKey}`}>{children}</Fragment>
    </TaskTimerBoundary>
  );
}

export function timerFrame(
  owner: {
    readonly client: OperationsClient;
    readonly grantKey: string;
    readonly storage?: StorageLike | null;
  },
  active: boolean,
  select: (() => void) | null,
  children: ReactNode,
): ReactElement {
  return (
    <TaskTimerProvider {...owner} active={active}>
      <TaskTimerSelection.Provider value={select}>{children}</TaskTimerSelection.Provider>
    </TaskTimerProvider>
  );
}

export function useTimerState() {
  const timer = useTaskTimer();
  const empty = useMemo(
    () => ({
      binding: null,
      attempt: null,
      changed: 0,
      unavailable: false,
      durability: 'none' as const,
    }),
    [],
  );
  const state = useSyncExternalStore(
    timer?.subscribe ?? (() => () => {}),
    timer?.snapshot ?? (() => empty),
    () => empty,
  );
  return { timer, state };
}

export function useTimerRead(client: OperationsClient, key: string) {
  const { timer, state } = useTimerState();
  const latest = useRef<object | null>(null);
  const reader = useMemo(() => ({ active: true }), [client, key, timer]);
  latest.current = reader;
  useEffect(() => {
    reader.active = true;
    return () => {
      reader.active = false;
    };
  }, [reader]);
  const run = () =>
    timer === null
      ? client.read<import('../../../../../packages/core-wire/src/index.ts').TaskReadResult>(
          'task.read',
          { recordId: key },
        )
      : timer.read(key, () => reader.active && latest.current === reader);
  return { run, changed: state.changed };
}

export function TaskTimerButton(props: {
  readonly task: TimerTask;
  readonly busy: boolean;
}): ReactElement {
  const { timer, state } = useTimerState();
  const running = state.binding?.task.id === props.task.id;
  const blocked = timer === null || state.attempt !== null || (state.binding !== null && !running);
  return (
    <button
      className="btn"
      type="button"
      data-timer
      data-running={running}
      aria-pressed={running}
      disabled={props.busy || blocked}
      onClick={() => (running ? timer?.stop(props.task.id) : timer?.start(props.task))}
    >
      <Icon name={running ? 'stop' : 'play'} size="xs" />
      {running ? 'Stop' : 'Start timer'}
    </button>
  );
}

export function TaskTimerStrip(props: {
  readonly onSelect: () => void;
  readonly open?: TimerTaskDoor;
}): ReactElement {
  const { timer, state } = useTimerState();
  const binding = state.binding;
  return (
    <div data-task-timer-strip>
      <button
        className="appbar__timer"
        type="button"
        data-timer
        title={binding === null ? 'Select task to time' : undefined}
        aria-label={binding === null ? 'Start timer: select a task' : undefined}
        data-running={binding !== null}
        disabled={timer === null || state.attempt !== null}
        onClick={() => (binding === null ? props.onSelect() : timer?.stop())}
      >
        {binding === null ? (
          <>
            <Icon name="play" size="xs" />
            Start timer
          </>
        ) : (
          <>
            <Icon name="stop" size="xs" />
            Stop
          </>
        )}
      </button>
      {binding === null ? null : <TimedTask task={binding.task} open={props.open} />}
      {binding?.running === null || binding === null ? null : (
        <Elapsed startedAt={binding.running.startedAt} />
      )}
      {state.unavailable ? (
        <span role="status">
          {binding !== null && state.attempt === null
            ? 'Task time could not be refreshed. Stop still files your known timer.'
            : 'Task time could not be refreshed.'}
        </span>
      ) : null}
      <TaskTimerNotice />
    </div>
  );
}

export function TaskTimerNotice(): ReactElement | null {
  const { timer, state } = useTimerState();
  const attempt = state.attempt;
  if (attempt === null && state.durability !== 'memory-only') return null;
  return (
    <span role="status" data-task-timer-notice>
      {state.durability === 'memory-only' ? (
        <span data-timer-custody>
          Timer recovery is only in this tab. Reload may show an older recovery.
        </span>
      ) : null}
      {attempt === null || timer === null ? null : <TimerAttempt timer={timer} attempt={attempt} />}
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
      {attempt.status === 'unknown' || attempt.status === 'refused' ? (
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

/** Keep page inputs mounted only through a timer-triggered reread of the same task. */
export function useTimerRefresh(changed: number, outcome: string, reload: () => void): boolean {
  const refreshing = useRef(false);
  useRereadOn(changed, () => {
    refreshing.current = true;
    reload();
  });
  if (outcome !== 'loading') refreshing.current = false;
  return refreshing.current;
}
