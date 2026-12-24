// SPDX-License-Identifier: AGPL-3.0-only
//
// The task panel (MP-4-8) as the dock's own `task` panel (DOCK.md section 2,
// row 6). Which task or draft it shows lives in the task panel's host
// (screens/task/panel-host.ts); the dock holds `task` in its open set while
// there is one, so the panel takes its place in the rank, the geometry,
// Escape's order and the phone's one panel like any other. Either side
// closing it closes the other: the dock's close, Close all, Escape or a solo
// press end the task panel through its own close (the timer's stop, the focus
// back on its door), and the task panel's own close takes `task` out of the
// dock. While the draft's Create is out the task panel's close refuses
// (A11-1), and the dock puts `task` back beside what is open, so no close
// leaves the draft. Putting it back mounts the draft again, and the draft
// finds its Create still out and waits for it (`DraftPanel.tsx`). The dock's
// own storage and history never bring the id back; the task panel's host
// keeps the open task and opens it again after a reload (S1), beside the rest
// of the dock the person left.
//
// **New task on every page (DOCK T-17, DP-02).** The To-dos panel's head New
// (`dock-props.tsx`) opens a draft filed from the page; the rail keeps the
// registry's doors (R34), so the Task tab shows only while the panel holds
// something. Any `[data-new-task]` control on the agency face opens a draft
// too, prefilled from the door, through the gesture law (a shift press opens
// it beside). The client face draws no dock, so its doors open nothing.

import { useEffect, useLayoutEffect, useRef, type ReactNode } from 'react';
import type { DockPanel, DockTab } from '@launchastro/ui';
import { PANEL_RANK, type PanelId } from '../panels.ts';
import { matchRoute } from '../routes.ts';
import { close, openByGesture } from './open-set.ts';
import type { DockModel } from './use-dock.ts';
import { doorContext, type PageContext } from '../screens/task/task-prefill.ts';

/** The task panel as the dock draws it. */
export interface TaskDock {
  /** A task or a new-task draft is open. */
  readonly open: boolean;
  /** Only an existing task has a key. Drafts and the empty Task tab link to the board. */
  readonly taskKey: string | null;
  readonly body: ReactNode;
  /** The open task's own page, or the board for a draft. */
  readonly door: string;
  /** Opened by Shift: beside the open panels, not alone (CS-7.29). */
  readonly beside?: boolean;
  /** The task panel's own close; false, closing nothing, while the draft's Create is out. */
  readonly close: () => boolean;
  /** A draft filed from the page or a door; null signed out. */
  readonly file: ((page: PageContext) => void) | null;
  /** The rail's Task tab while nothing is open: the last task opened, or the plain line (#2588). */
  readonly reopen?: (beside: boolean) => void;
}

const LABEL = 'Task';

/**
 * Keeps `task` in the dock's open set exactly while the task panel holds
 * something. `agency`: the dock is drawn, so a door opens a draft in it.
 */
export function useTaskDock(dock: DockModel, task: TaskDock | null, agency: boolean): void {
  const open = task?.open ?? false;
  // A task opened by Shift (CS-7.29) sits beside what is open, as a door's shift press does.
  const taskBeside = task?.beside ?? false;
  const docked = dock.state.open.includes('task');
  const last = useRef({ open: false, docked: false });
  const { change } = dock;
  const closeTask = task?.close;
  const file = agency ? (task?.file ?? null) : null;
  // A door's shift press opens the panel beside what is open. A task open from
  // the first frame is the one kept across a reload: it comes back beside the
  // panels the dock kept, never in their place.
  const beside = useRef(open);
  const openNow = useRef(open);
  openNow.current = open;
  useEffect(() => {
    const onClick = (event: MouseEvent): void => {
      const door = (event.target as Element | null)?.closest<HTMLElement>('[data-new-task]');
      if (event.defaultPrevented || file === null || door === null || door === undefined) return;
      event.preventDefault();
      // Beside applies to the panel's own open; a panel already open stays where it is.
      beside.current = event.shiftKey && !openNow.current;
      file(doorContext(door));
    };
    document.addEventListener('click', onClick);
    return () => {
      document.removeEventListener('click', onClick);
    };
  }, [file]);
  useClosedByOwnDoor(open, task?.taskKey ?? null, closeTask);
  // A layout effect: the task panel's own close runs in the commit the dock
  // drops the panel in, before the page paints.
  useLayoutEffect(() => {
    const was = last.current;
    last.current = { open, docked };
    if (open && !was.open) {
      // A row or a door opened a task: plain alone, Shift beside (the gesture law).
      const shift = beside.current || taskBeside;
      beside.current = false;
      if (!docked) change((state) => openByGesture(state, 'task', shift));
    } else if (!open && docked) {
      change((state) => close(state, 'task'));
    } else if (open && was.docked && !docked) {
      // The task panel's own close; while the draft's Create is out it closes
      // nothing, and the panel stays, beside what is open.
      const closed = closeTask?.() ?? true;
      if (!closed) change((state) => openByGesture(state, 'task', true));
    }
  }, [open, docked, taskBeside, change, closeTask, file]);
}

/**
 * The task's full page opened from the panel's own door (#3408): the panel
 * would show the same task again beside it, so it closes, as does a panel
 * restored by a reload onto that page. Nothing else closes it: a panel opened
 * from the task's own page stays open (#3627).
 */
function useClosedByOwnDoor(
  open: boolean,
  taskKey: string | null,
  closeTask: (() => boolean) | undefined,
): void {
  // A panel kept across a reload onto its own task's page closes once (#3434).
  const restored = useRef(open);
  useEffect(() => {
    if (!restored.current) return;
    restored.current = false;
    if (taskKey !== null && onOwnPage(taskKey)) closeTask?.();
  }, [taskKey, closeTask]);
  useEffect(() => {
    // Only an existing task has a full page; a draft's door is the board (#3434).
    if (!open || taskKey === null) return;
    const onClick = (event: MouseEvent): void => {
      const pressed = (event.target as Element | null)?.closest(OWN_DOOR);
      // The dock's door holds back the browser's own follow only when the app
      // opens the page itself, so a new tab or window leaves the panel be.
      if (pressed === null || pressed === undefined || !event.defaultPrevented) return;
      if (onOwnPage(taskKey)) closeTask?.();
    };
    document.addEventListener('click', onClick);
    return () => {
      document.removeEventListener('click', onClick);
    };
  }, [open, taskKey, closeTask]);
}

const OWN_DOOR = '[data-panel-id="task"] [data-act="door"]';

const onOwnPage = (taskKey: string): boolean => {
  const page = matchRoute(window.location.pathname);
  return page?.id === 'agency:task-detail' && page.params.key === taskKey;
};

const rank = (id: string): number => PANEL_RANK.indexOf(id as PanelId);

/** The rail's tabs, with the Task tab always in its rank (#2588); lit while the task panel is in the dock. */
export function withTaskTab(
  tabs: readonly DockTab[],
  task: TaskDock | null,
  docked: boolean,
): readonly DockTab[] {
  const open = task?.open === true && docked;
  const mine: DockTab = { id: 'task', label: LABEL, icon: 'list-check', count: null, open };
  return [...tabs, mine].toSorted((a, b) => rank(a.id) - rank(b.id));
}

/** The Task panel: the dock's head over the task panel's body. */
export const taskPanelOf = (
  task: TaskDock,
  walked: Pick<DockPanel, 'canBack' | 'canForward' | 'scrollTop'>,
): DockPanel => ({
  id: 'task',
  label: LABEL,
  ariaLabel: 'Task: the task open in the dock',
  icon: 'list-check',
  // The door opens the task's full page under Nathan's window with ticks
  // (50bf); the check-list is this quick panel's task, the briefcase all tasks.
  doorIcon: 'task-page',
  doorLabel: 'Open the full task page',
  door: task.door,
  ...walked,
  body: task.body,
});
