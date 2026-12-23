// SPDX-License-Identifier: AGPL-3.0-only
// The board and dependent task/list reads follow BOARD on the tab's existing
// stream. Inbox-only changes leave them alone.
import { useCallback, useEffect, useMemo, useRef } from 'react';
import type { TaskReadResult } from '../../../../packages/core-wire/src/index.ts';
import type { ReadState } from './authorised-read.ts';
import type { OperationsClient } from '../operations/client.ts';
import { hubOf, type LiveChange } from './live.ts';
import { useRead, type UseReadOptions } from './use-read.ts';
import { tabRollupFloor, type RollupFloor } from './rollup-floor.ts';

export const BOARD = 'board';
const BOARD_TOPICS: readonly string[] = [BOARD];
const TASK_DEPENDENCIES: readonly string[] = [BOARD, 'clients', 'people'];
const NO_TOPICS: readonly string[] = [];

function useBoardChanges(
  client: OperationsClient,
  grantKey: string,
  onChange: (change: LiveChange) => void,
  admitted: boolean,
  floor = true,
  topics: readonly string[] = BOARD_TOPICS,
): void {
  const current = useRef(onChange);
  current.current = onChange;
  useEffect(() => {
    if (!admitted) return;
    const off = topics.map((topic) =>
      hubOf(client).follow(
        topic,
        (change) => {
          current.current(change);
        },
        { floor },
      ),
    );
    return () => {
      for (const stop of off) stop();
    };
  }, [client, grantKey, admitted, floor, topics]);
}

export type DependencyAdmission = 'admitted' | 'recovering' | 'withdrawn';

/** An outage is not a new authority answer; denial or a different owner is. */
export function dependencyAdmission<T>(state: ReadState<T>, own: boolean): DependencyAdmission {
  if (!own || state.outcome === 'denied') return 'withdrawn';
  if (state.outcome === 'loading' || state.outcome === 'unavailable') return 'recovering';
  return 'admitted';
}

/** The person read adds Client facts (even null); delegated detail omits them. */
export function taskDependencyAdmission(
  state: ReadState<TaskReadResult>,
  own: boolean,
): DependencyAdmission {
  const admission = dependencyAdmission(state, own);
  if (admission !== 'admitted') return admission;
  const value = state.outcome === 'loading' ? state.previous : state.value;
  return value !== null && 'task' in value && 'client' in value.task ? 'admitted' : 'withdrawn';
}

/** A frame requests another authorised read; it never carries task data. */
export function useTaskDependencies(
  client: OperationsClient,
  grantKey: string,
  refresh: () => void,
  admission: DependencyAdmission,
): void {
  const previous = useRef({ client, grantKey, admitted: false });
  const sameOwner = previous.current.client === client && previous.current.grantKey === grantKey;
  const admitted =
    admission === 'admitted' ||
    (admission === 'recovering' && sameOwner && previous.current.admitted);
  previous.current = { client, grantKey, admitted };
  useBoardChanges(
    client,
    grantKey,
    (change) => {
      if (change !== 'inbox') refresh();
    },
    admitted,
    false,
    TASK_DEPENDENCIES,
  );
}

/** A dependent projection follows the existing board channel and its fallback. */
export function useBoardDependency(
  client: OperationsClient,
  grantKey: string,
  reload: () => void,
): void {
  useBoardChanges(
    client,
    grantKey,
    (change) => {
      if (change !== 'inbox') reload();
    },
    true,
  );
}

function boardProjectionSource(floor: RollupFloor) {
  let pending: { readonly run: () => void; readonly board: boolean } | null = null;
  const schedule = (run: () => void, board: boolean): void => {
    if (pending !== null) {
      if (board) pending = { run, board };
      return;
    }
    pending = { run, board };
    queueMicrotask(() => {
      const next = pending;
      pending = null;
      next?.run();
    });
  };
  return {
    floor: {
      follow: (run: () => void) =>
        floor.follow(() => {
          schedule(run, false);
        }),
    },
    board: (run: () => void) => {
      schedule(run, true);
    },
    withdraw: () => {
      if (pending?.board !== true) return;
      pending = null;
    },
    stop: () => {
      pending = null;
    },
  };
}

/** Row and vocabulary dependencies retain their floor, coalesced with board changes. */
export function useBoardProjectionRead<T>(
  client: OperationsClient,
  options: UseReadOptions<T>,
  subscription: 'board' | 'floor-only' = 'board',
  dependencies: readonly string[] = NO_TOPICS,
) {
  const topics = useMemo(
    () => (subscription === 'board' ? [BOARD, ...dependencies] : dependencies),
    [subscription, dependencies],
  );
  const floor = options.rollup ?? tabRollupFloor();
  const source = useMemo(() => boardProjectionSource(floor), [client, options.grantKey, floor]);
  // Retire queued callbacks during the render that changes the owner, before passive cleanup.
  const current = useRef(source);
  if (current.current !== source) {
    current.current.stop();
    current.current = source;
  }
  const read = useRead({ ...options, rollup: source.floor });
  if (!read.own || read.state.outcome === 'denied') source.withdraw();
  const refresh = useCallback(() => {
    source.board(read.refresh);
  }, [source, read.refresh]);
  useBoardChanges(
    client,
    options.grantKey,
    (change) => {
      if (change !== 'inbox') source.board(read.reload);
    },
    topics.length > 0,
    false,
    topics,
  );
  useEffect(
    () => () => {
      source.stop();
    },
    [source],
  );
  return { ...read, refresh };
}
