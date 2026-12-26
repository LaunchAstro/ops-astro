// SPDX-License-Identifier: AGPL-3.0-only
//
// The operation ids of time logs whose answer was lost, by task (#1443). They
// live with the tab's one timer owner, above the dock and the task page, so a
// retry from a reopened dock or from the page is the same write and the server
// keeps one entry. A new owner (another business or person) starts with none.
//
// A held id is let go by a known answer, or once the person types a duration
// while the task shows the lost entry: they can see it was logged, so what they
// type next is a new one. A retry of the words still in the box is not typing.

import { useRef } from 'react';
import type { TimeEntryView } from '../../../../../packages/core-wire/src/index.ts';
import { holding, type Held } from './held-operations.ts';
import { useTaskTimer } from './task-timer-context.tsx';

interface TaskLogs {
  readonly ids: Held;
  /** The entries the task showed when the first of these logs was sent. */
  readonly before: ReadonlySet<string>;
  /** Logs sent since and known to be stored. */
  stored: number;
}

export class HeldLogs {
  private readonly tasks = new Map<string, TaskLogs>();

  hold(taskId: string, duration: string, entries: readonly TimeEntryView[], mint: () => string) {
    const task = this.tasks.get(taskId) ?? {
      ids: {},
      before: new Set(entries.map((entry) => entry.id)),
      stored: 0,
    };
    this.tasks.set(taskId, task);
    const attempt = holding(task.ids, 'time.log', duration, mint);
    const settle = (kind: string): void => {
      attempt.settle(kind);
      if (kind === 'ok') task.stored += 1;
      if (lostIn(task) === 0 && this.tasks.get(taskId) === task) this.tasks.delete(taskId);
    };
    return { id: attempt.id, settle };
  }

  /** The person typed in the box while `entries` were shown. */
  typed(taskId: string, entries: readonly TimeEntryView[]): void {
    const task = this.tasks.get(taskId);
    if (task === undefined) return;
    const shown = entries.filter((entry) => entry.source === 'log' && !task.before.has(entry.id));
    if (shown.length - task.stored >= lostIn(task)) this.tasks.delete(taskId);
  }
}

const lostIn = (task: TaskLogs): number =>
  Object.values(task.ids).filter((id) => id !== undefined).length;

const OWNED = new WeakMap<object, HeldLogs>();

/** The tab owner's held logs; a box outside any owner keeps its own. */
export function useHeldLogs(): HeldLogs {
  const own = useRef({});
  const owner = useTaskTimer() ?? own.current;
  const held = OWNED.get(owner) ?? new HeldLogs();
  OWNED.set(owner, held);
  return held;
}
