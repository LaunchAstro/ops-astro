// SPDX-License-Identifier: AGPL-3.0-only
import { useState, type ReactElement } from 'react';
import { Avatar, useStaffProfiles } from '@launchastro/ui';
import {
  HISTORY_OPERATIONS,
  type InternalTaskDetail as Task,
} from '../../../../../packages/core-wire/src/index.ts';
import { whatOf, whoOf } from './History.tsx';
import { minutesText } from './time-format.ts';
import { useSignedInName } from '../../app-state.ts';
import { BUSINESS_CLOCK, todayOn } from './due-dates.ts';

interface Row {
  readonly id: string;
  readonly at: string;
  readonly who: string;
  readonly personId?: string | null;
  readonly actorId?: string | undefined;
  readonly what: string;
  readonly comment?: string;
}

function rowsOf(task: Task, person: string | null, you: string | null): readonly Row[] {
  return [
    ...task.history
      .filter((entry) => Object.hasOwn(HISTORY_OPERATIONS, entry.operation))
      .map((entry, index) => ({
        id: `history:${entry.eventId ?? index}`,
        at: entry.at,
        who: whoOf(entry),
        personId: entry.personId,
        what: whatOf(entry),
      })),
    ...(task.time?.entries ?? []).map((entry) => ({
      id: `time:${entry.id}`,
      at: entry.startedAt,
      who: person ?? 'You',
      personId: you,
      what: entry.minutes === null ? 'Started a timer' : `Logged ${minutesText(entry.minutes)}`,
    })),
    ...task.comments.map((comment) => ({
      id: `comment:${comment.id}`,
      at: comment.posted_at,
      who: comment.authorName ?? 'Someone',
      actorId: comment.authorName ? comment.author : undefined,
      what: comment.audience === 'client' ? 'Sent a client message' : 'Added an internal note',
      comment: comment.id,
    })),
  ]
    .filter((row) => Number.isFinite(Date.parse(row.at)))
    .toSorted((a, b) => Date.parse(b.at) - Date.parse(a.at) || a.id.localeCompare(b.id));
}

function dayLabel(day: string): string {
  const now = new Date();
  if (day === todayOn(now)) return 'Today';
  const yesterday = new Date(now.getTime() - 86400000);
  if (day === todayOn(yesterday)) return 'Yesterday';
  return new Date(`${day}T12:00:00+10:00`).toLocaleDateString('en-AU', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: BUSINESS_CLOCK,
  });
}

/** Only recorded times are dated here. The read has no subtask completion times. */
export function ActivityLog(props: {
  readonly task: Task;
  readonly onComment: (id: string) => void;
}): ReactElement {
  const [work, setWork] = useState(false);
  const [earlier, setEarlier] = useState(false);
  const rows = rowsOf(props.task, useSignedInName(), useStaffProfiles().you).filter(
    (row) => !work || row.comment === undefined,
  );
  const grouped = groupDays(rows);
  const shown = earlier ? grouped : grouped.slice(0, 2);
  return (
    <section className="sb__sect dact" data-activity>
      <div className="sb__sh">
        <span className="sb__k">Activity</span>
        <ActivityFilter work={work} onWork={setWork} />
      </div>
      {rows.length === 0 ? <p className="card__sub">Nothing has changed on this one yet.</p> : null}
      {shown.map(([day, entries]) => (
        <div key={day} className="dact__day">
          <h3>{dayLabel(day)}</h3>
          {entries.map((row) => (
            <ActivityRow key={row.id} row={row} onComment={props.onComment} />
          ))}
        </div>
      ))}
      {grouped.length <= 2 ? null : (
        <button
          type="button"
          className="tt__more"
          aria-expanded={earlier}
          onClick={() => setEarlier(!earlier)}
        >
          {earlier
            ? 'Hide earlier days'
            : `Show ${grouped.length - 2} earlier ${grouped.length === 3 ? 'day' : 'days'}`}
        </button>
      )}
    </section>
  );
}

function groupDays(rows: readonly Row[]): [string, Row[]][] {
  const days = new Map<string, Row[]>();
  for (const row of rows) {
    const day = todayOn(new Date(row.at));
    const group = days.get(day) ?? [];
    group.push(row);
    days.set(day, group);
  }
  return [...days];
}

function ActivityFilter(props: {
  readonly work: boolean;
  readonly onWork: (work: boolean) => void;
}): ReactElement {
  const { work, onWork } = props;
  return (
    <div className="dact__show" role="group" aria-label="Activity filter">
      <button
        className="btn btn--sm"
        type="button"
        aria-pressed={!work}
        data-activity-filter="all"
        onClick={() => onWork(false)}
      >
        All
      </button>
      <button
        className="btn btn--sm"
        type="button"
        aria-pressed={work}
        data-activity-filter="work"
        onClick={() => onWork(true)}
      >
        Work only
      </button>
    </div>
  );
}

function ActivityRow(props: {
  readonly row: Row;
  readonly onComment: (id: string) => void;
}): ReactElement {
  const { row } = props;
  return (
    <div className="dact__row" data-kind={row.comment === undefined ? 'work' : 'chat'}>
      <Avatar name={row.who} personId={row.personId} actorId={row.actorId} />
      <span className="sb__state">
        <b>{row.who}</b> {row.what}
        {row.comment === undefined ? null : (
          <>
            {' '}
            <button
              className="btn btn--ghost btn--sm"
              type="button"
              data-activity-comment={row.comment}
              onClick={() => props.onComment(row.comment ?? '')}
            >
              View message
            </button>
          </>
        )}
      </span>
      <time dateTime={row.at}>
        {new Date(row.at).toLocaleTimeString('en-AU', {
          hour: 'numeric',
          minute: '2-digit',
          timeZone: BUSINESS_CLOCK,
        })}
      </time>
    </div>
  );
}
