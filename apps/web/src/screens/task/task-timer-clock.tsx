// SPDX-License-Identifier: AGPL-3.0-only
//
// The running timer's clock and the timed task's name in the top bar. The
// clock counts up in `h:mm:ss`, ticking each second; the bar's copy and the
// task panel's (where Log time stands while the timer runs) are the same.

import { useEffect, useState, type ReactElement } from 'react';
import type { TimerTask } from './task-timer.ts';

const pad = (value: number): string => String(value).padStart(2, '0');

/** A running timer's time so far, `h:mm:ss`, ticking each second. */
export function Elapsed(props: {
  readonly startedAt: string;
  readonly className?: string;
  /** Marks a clock other than the bar's, so each place is found by its own attribute. */
  readonly clock?: 'panel' | 'other' | 'team';
}): ReactElement {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const tick = setInterval(() => setNow(Date.now()), 1000);
    return () => {
      clearInterval(tick);
    };
  }, []);
  const seconds = Math.max(0, Math.floor((now - Date.parse(props.startedAt)) / 1000));
  const minutes = Math.floor(seconds / 60);
  const shown = `${Math.floor(minutes / 60)}:${pad(minutes % 60)}:${pad(seconds % 60)}`;
  const where =
    props.clock === 'panel'
      ? { 'data-time-running-clock': '' }
      : props.clock === 'other'
        ? { 'data-others-working-clock': '' }
        : props.clock === 'team'
          ? { 'data-team-timing-clock': '' }
          : { 'data-task-timer-elapsed': '', 'data-started-at': props.startedAt };
  return (
    <span className={props.className} {...where}>
      {shown}
    </span>
  );
}

/** Where the bar's task name leads: the task's address, and the app's own navigation. */
export interface TimerTaskDoor {
  readonly href: (key: string) => string;
  readonly go: (path: string) => void;
}

/** The timed task's name in the bar: a link to the task when its key is known. */
export function TimedTask(props: {
  readonly task: TimerTask;
  readonly open: TimerTaskDoor | undefined;
}): ReactElement {
  const { task, open } = props;
  const name = task.title ?? task.key ?? 'Task unavailable';
  if (task.key === undefined || open === undefined)
    return (
      <span className="appbar__timertask" data-task-timer-task title={name}>
        {name}
      </span>
    );
  const path = open.href(task.key);
  return (
    <a
      className="appbar__timertask"
      data-task-timer-task
      href={path}
      title={`Open ${name}`}
      onClick={(event) => {
        if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey) return;
        event.preventDefault();
        open.go(path);
      }}
    >
      {name}
    </a>
  );
}
