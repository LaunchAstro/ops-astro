// SPDX-License-Identifier: AGPL-3.0-only
import { useAnsweredKeys, mayOffer } from '../../data/held-keys.ts';
import { useLiveRefresh } from '../../data/live-refresh.ts';
import { TimerNotice } from './task-timer-notice.tsx';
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
const CanWrite = createContext(true);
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
    if (current() && props.active !== false && timer.snapshot().unavailable) refresh();
  }, [timer, props.client, props.active]);
  useLiveRefresh(props.client, props.grantKey, 'account', refresh, props.active === true);
}

export function TaskTimerProvider(props: {
  readonly client: OperationsClient;
  readonly grantKey: string;
  readonly storage?: StorageLike | null;
  readonly active?: boolean;
  readonly recoverOnLoad?: boolean;
  readonly children: ReactNode;
}): ReactElement {
  const canWrite = mayOffer(useAnsweredKeys(props.client), 'time:write');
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
  useTimerDiscovery(timer, props.client, props.active, props.recoverOnLoad);
  useLiveTimerRefresh(props, timer, () => owner.active && latest.current === owner);
  return (
    <Context.Provider value={props.active === false ? null : timer}>
      <CanWrite.Provider value={canWrite}>{props.children}</CanWrite.Provider>
    </Context.Provider>
  );
}

function useTimerDiscovery(
  timer: TaskTimer,
  client: OperationsClient,
  active: boolean | undefined,
  onLoad: boolean | undefined,
): void {
  const discovered = useRef<{ timer: TaskTimer; client: OperationsClient } | null>(null);
  useEffect(() => {
    if (onLoad !== true || active === false) return;
    if (discovered.current?.timer === timer && discovered.current.client === client) return;
    discovered.current = { timer, client: client };
    void timer.recover();
  }, [timer, client, active, onLoad]);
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
    <TaskTimerProvider {...owner} active={active} recoverOnLoad>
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

/** Whether this person may stop their timer: one answer for the page, the strip and the board. */
export const useMayStopTimer = (state: TimerState): boolean =>
  useContext(CanWrite) && state.stopDenied !== true;

export function TaskTimerButton(props: {
  readonly task: TimerTask;
  readonly busy: boolean;
}): ReactElement {
  const { timer, state } = useTimerState();
  const mayStop = useMayStopTimer(state);
  const running = state.binding?.task.id === props.task.id;
  const blocked = timer === null || state.attempt !== null || (state.binding !== null && !running);
  if (running && !mayStop)
    return <span role="status">You no longer have permission to stop this timer.</span>;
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
  const mayStop = useMayStopTimer(state);
  const cannotStop = binding !== null && !mayStop;
  return (
    <div data-task-timer-strip>
      {cannotStop ? (
        <span role="status">You no longer have permission to stop this timer.</span>
      ) : (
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
          <Icon name={binding === null ? 'play' : 'stop'} size="xs" />
          {binding === null ? 'Start timer' : 'Stop'}
        </button>
      )}
      {binding === null ? null : <TimedTask task={binding.task} open={props.open} />}
      {binding?.running === null || binding === null ? null : (
        <Elapsed startedAt={binding.running.startedAt} />
      )}
      {state.unavailable && !cannotStop ? (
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
  return <TimerNotice {...useTimerState()} />;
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
