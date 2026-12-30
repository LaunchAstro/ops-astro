// SPDX-License-Identifier: AGPL-3.0-only
//
// The one row of filters above the Notifications list, in the panel and on the
// page, and the list of tasks with unread messages (#4059). A filter's figure is
// the open entries it shows. Unread tasks are no entries: they are the sidebar's
// own list, whole, and add nothing to the bell.

import type { ReactElement } from 'react';
import { Segmented } from '../kit/controls-toggles.tsx';
import { Empty } from '../primitives/Absence.tsx';
import { Icon } from '../primitives/Icon.tsx';
import { countOf, INBOX_FILTERS, type InboxFilter, type InboxItem } from '../state/inbox.ts';
import { follow, type OpenHow } from './gesture.ts';

/** One task where messages wait for the reader, as `task.unread` answers it. */
export interface UnreadTaskRow {
  readonly key: string;
  readonly title: string | null;
  readonly unread: number;
  readonly mentions: number;
  /** The first of them, which the row opens. */
  readonly firstMessageId: string;
}

const LABEL: Readonly<Record<InboxFilter, string>> = {
  all: 'All',
  mentions: 'Mentions',
  replies: 'Replies',
  assigned: 'Assigned',
  tasks: 'Unread in tasks',
};

/** What a filter says with nothing under it; All has its two tabs' own lines. */
export const EMPTY_FILTER: Readonly<Record<Exclude<InboxFilter, 'all'>, string>> = {
  mentions: 'Nobody has mentioned you.',
  replies: 'No replies in your threads.',
  assigned: 'Nothing is newly assigned to you.',
  tasks: 'No unread messages in your tasks.',
};

export function FilterRow(props: {
  readonly items: readonly InboxItem[];
  readonly tasks: readonly UnreadTaskRow[] | null;
  readonly value: InboxFilter;
  readonly onChange: (filter: InboxFilter) => void;
}): ReactElement {
  return (
    <Segmented
      look="facet"
      label="Show notifications"
      value={props.value}
      options={INBOX_FILTERS.map((filter) => {
        const count =
          filter === 'tasks' ? (props.tasks?.length ?? 0) : countOf(props.items, filter);
        return { value: filter, label: LABEL[filter], count: count === 0 ? undefined : count };
      })}
      onChange={(value) => {
        props.onChange(INBOX_FILTERS.find((filter) => filter === value) ?? 'all');
      }}
    />
  );
}

const said = (count: number, one: string): string =>
  `${String(count)} ${one}${count === 1 ? '' : 's'}`;

/** "3 new messages, 1 mention": what waits in a task, in words. */
function waitsIn({ unread, mentions }: UnreadTaskRow): string {
  return [
    ...(unread > 0 ? [said(unread, 'new message')] : []),
    ...(mentions > 0 ? [said(mentions, 'mention')] : []),
  ].join(', ');
}

/** Every task once, newest first; null is a list not read, which is not an empty one. */
export function UnreadTasks(props: {
  readonly tasks: readonly UnreadTaskRow[] | null;
  readonly taskHref: (key: string, messageId?: string) => string;
  readonly onOpenTask: (key: string, how: OpenHow, messageId?: string) => void;
}): ReactElement {
  const { tasks } = props;
  if (tasks === null)
    return (
      <Empty look="inline" title="Your tasks are not read yet. They appear here by themselves." />
    );
  if (tasks.length === 0) return <Empty look="inline" title={EMPTY_FILTER.tasks} />;
  return (
    <div className="nt__band">
      {tasks.map((task) => (
        <a
          key={task.key}
          className="nt__row"
          href={props.taskHref(task.key, task.firstMessageId)}
          onClick={(event) => {
            follow(event, (how) => {
              props.onOpenTask(task.key, how, task.firstMessageId);
            });
          }}
        >
          <span className="nt__mark nt__mark--team" aria-hidden="true">
            <Icon name="comment-alt" size="sm" />
          </span>
          <span className="nt__body">
            <span className="nt__text">{task.title ?? task.key}</span>
            <span className="nt__meta">
              <span className="nt__on">{waitsIn(task)}</span>
            </span>
          </span>
        </a>
      ))}
    </div>
  );
}
