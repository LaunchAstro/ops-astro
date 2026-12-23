// SPDX-License-Identifier: AGPL-3.0-only
//
// The Projects page's My time tab (#2535): the reader's own time entries in
// one week, over `time.mine`, by the local day each started on, with each
// day's total and the week's (`my-time-week.ts`). A task is a link to its
// page; an entry on a task the reader can no longer open says so and links
// nowhere, since the server sent nothing of that task; a running timer reads
// as running and adds to no total until it stops. Previous and Next move a
// week at a time.
//
// Each week is mounted under the reader's grant key and its own start, so a
// switch of business, person or week starts its read afresh: an answer for
// the week or the person before is never drawn.

import { useState, type MouseEvent, type ReactElement } from 'react';
import { Button, Card } from '@launchastro/ui';
import type { MyTimeEntry, TimeMineResult } from '../../../../../packages/core-wire/src/index.ts';
import type { OperationsClient } from '../../operations/client.ts';
import { useRead } from '../../data/use-read.ts';
import { hubOf } from '../../data/live.ts';
import { tabRollupFloor } from '../../data/rollup-floor.ts';
import { pathTo } from '../../routes.ts';
import { RecordState } from '../../views/record-state.tsx';
import { TeamTiming } from './team-timing.tsx';
import {
  daysOf,
  finishedMinutes,
  formatMinutes,
  shiftWeek,
  weekStarting,
  weekWindow,
} from './my-time-week.ts';

/** A formatter in the zone the browser is in when it draws, the one the days are grouped in. */
const formatOf =
  (options: Intl.DateTimeFormatOptions) =>
  (at: Date): string =>
    new Intl.DateTimeFormat('en-AU', options).format(at);
const DAY = { format: formatOf({ weekday: 'long', day: 'numeric', month: 'long' }) };
const SHORT = { format: formatOf({ day: 'numeric', month: 'short' }) };
const YEAR = { format: formatOf({ day: 'numeric', month: 'short', year: 'numeric' }) };
const CLOCK = { format: formatOf({ hour: 'numeric', minute: '2-digit' }) };

/** What an entry on a task the reader can no longer open says in its place. */
export const NO_LONGER_OPEN = 'A task you can no longer open';

export interface MyTimeProps {
  readonly client: OperationsClient;
  readonly grantKey: string;
  /** Opens a task's page through the application's own navigation. */
  readonly navigate: (path: string) => void;
  /** The clock the first week is read from; the browser's when absent. */
  readonly now?: () => Date;
}

export function MyTime(props: MyTimeProps): ReactElement {
  const [start, setStart] = useState(() => weekStarting((props.now ?? (() => new Date()))()));
  const last = new Date(shiftWeek(start, 1).getTime() - 1);
  return (
    <div className="stack" data-my-time>
      <div className="card__head">
        <Button variant="ghost" onClick={() => setStart(shiftWeek(start, -1))}>
          <span data-act="previous-week">Previous week</span>
        </Button>
        <p className="card__sub" data-my-time-week>
          {SHORT.format(start)} to {YEAR.format(last)}
        </p>
        <Button variant="ghost" onClick={() => setStart(shiftWeek(start, 1))}>
          <span data-act="next-week">Next week</span>
        </Button>
      </div>
      <TeamTiming client={props.client} grantKey={props.grantKey} />
      <Week key={`${props.grantKey}:${start.toISOString()}`} {...props} start={start} />
    </div>
  );
}

function Week(props: MyTimeProps & { readonly start: Date }): ReactElement {
  const { client, grantKey, start } = props;
  const read = useRead<TimeMineResult>({
    live: { hub: hubOf(client), floor: false, topic: () => 'account' },
    rollup: tabRollupFloor(),
    grantKey,
    run: () => client.read<TimeMineResult>('time.mine', weekWindow(start)),
    isEmpty: (value) => value.entries.length === 0,
    deps: [client],
  });
  return (
    <RecordState
      state={read.state}
      subject="your time"
      onRetry={read.reload}
      empty={<p className="card__sub">No time in this week.</p>}
    >
      {(loaded) => (
        <>
          <p className="card__sub">
            Week total{' '}
            <strong data-week-total>{formatMinutes(finishedMinutes(loaded.entries))}</strong>
          </p>
          {daysOf(loaded.entries).map((day) => (
            <div key={day.day} data-my-time-day={day.day}>
              <Card
                title={DAY.format(day.at)}
                flush
                actions={<strong data-day-total>{formatMinutes(day.minutes)}</strong>}
              >
                <ul>
                  {day.entries.map((entry) => (
                    <EntryRow key={entry.id} entry={entry} navigate={props.navigate} />
                  ))}
                </ul>
              </Card>
            </div>
          ))}
          {loaded.more ? <p className="card__sub">Not every entry in this week is shown.</p> : null}
        </>
      )}
    </RecordState>
  );
}

/** A press the browser's link action owns: not the primary button, or any modifier held. */
const modified = (event: MouseEvent<HTMLAnchorElement>): boolean =>
  event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey;

function EntryRow(props: {
  readonly entry: MyTimeEntry;
  readonly navigate: (path: string) => void;
}): ReactElement {
  const { entry, navigate } = props;
  const { task } = entry;
  const href = task === null ? null : pathTo('agency:task-detail', { key: task.key ?? task.id });
  const label = task === null ? NO_LONGER_OPEN : [task.key, task.title].filter(Boolean).join(' ');
  const meta = [CLOCK.format(new Date(entry.startedAt)), entry.note].filter((part) => part !== '');
  return (
    <li className="lrow lrow--page" data-my-time-entry={entry.id}>
      <span className="lrow__main">
        <span className="lrow__title">
          {href === null ? (
            <span data-task-gone>{label}</span>
          ) : (
            <a
              href={href}
              onClick={(event) => {
                if (modified(event)) return;
                event.preventDefault();
                navigate(href);
              }}
            >
              {label}
            </a>
          )}
        </span>
        <span className="lrow__meta">{meta.join(' · ')}</span>
      </span>
      <span className="lrow__trail" data-running={entry.running ? '' : undefined}>
        {entry.running ? 'Running' : formatMinutes(entry.minutes ?? 0)}
      </span>
    </li>
  );
}
