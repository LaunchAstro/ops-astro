// SPDX-License-Identifier: AGPL-3.0-only
//
// The dock's Notifications panel, `/inbox/` and the bell (MP-7-3, CS-7.28, CS-7.29, CS-7.39): the
// designed face of INB-1's inbox. A row opens its task, or a chat mention's conversation, at the
// message a mention is about. It draws `inbox.read` and `inbox.count` as they arrive, and its one
// change is "Mark all as read", which closes the mentions drawn (#4055). Opening the panel,
// switching tabs, opening the closed items or scrolling leave every count where it was. The owed
// figure is always `inbox.count`'s, never a tally of the rows drawn. A row of filters above the list
// shows one kind alone (#4059); the two tabs stand under All.

import { useState, type ReactElement } from 'react';
import { Empty } from '../primitives/Absence.tsx';
import { TabPanel, TabStrip } from '../primitives/Tabs.tsx';
import { follow, type OpenHow } from './gesture.ts';
import {
  EMPTY_FILTER,
  FilterRow,
  UnreadTasks,
  type UnreadTaskRow,
} from './NotificationsFilters.tsx';
import { GroupHead, KindMark, MarkAllRead } from './NotificationsParts.tsx';
import {
  bandHeads,
  bandOf,
  doorOf,
  filtered,
  groupsOf,
  liveCount,
  type DrawnItem,
  type InboxBand,
  type InboxFilter,
  type InboxGroup,
  type InboxGroupRef,
  type InboxItem,
  type InboxTab,
} from '../state/inbox.ts';

export type { OpenHow } from './gesture.ts';
export { Bell } from './NotificationsParts.tsx';

export interface NotificationsProps {
  /** `inbox.read`'s items, as it returned them. */
  readonly items: readonly InboxItem[];
  /** `inbox.count`'s owed figure. */
  readonly owedCount: number;
  readonly groupOf: (item: InboxItem) => InboxGroupRef;
  /** Each door takes the message an entry is about, where it is about one. */
  readonly taskHref: (key: string, messageId?: string) => string;
  readonly onOpenTask: (key: string, how: OpenHow, messageId?: string) => void;
  readonly conversationHref: (conversationId: string, messageId?: string) => string;
  readonly onOpenConversation: (conversationId: string, how: OpenHow, messageId?: string) => void;
  /** Closes the open mentions and replies named; absent, the control is not drawn. */
  readonly onMarkAllRead?: ((itemIds: readonly string[]) => void) | undefined;
  readonly onOpenClient: (key: string, how: OpenHow) => void;
  /** `task.unread`'s tasks, null while not read; absent, the filters are not drawn. */
  readonly unreadTasks?: readonly UnreadTaskRow[] | null | undefined;
  /** The filter the address asks for. A new one is taken as it arrives; the reader's own choice holds. */
  readonly show?: InboxFilter | undefined;
}

const REASON: Readonly<Record<InboxItem['reason'], string>> = {
  decision: 'Decision needed',
  waiting_run: 'Run waiting',
  run_finished: 'Run finished',
  assignment: 'Assigned to you',
  mention: 'Mentioned you',
  incident: 'Incident',
  client_comment: 'Client comment',
  delete_request: 'Asks to delete',
  reply: 'Replied in your thread',
};

const TABS: readonly { readonly id: InboxTab; readonly label: string; readonly empty: string }[] = [
  { id: 'owed', label: 'Owed a response', empty: 'Nothing is waiting on your answer.' },
  { id: 'info', label: 'No response needed', empty: 'Nothing new to read.' },
];

const BAND_HEAD: Readonly<Record<Exclude<InboxBand, 'done'>, string>> = {
  owe: 'Owed a response',
  fyi: 'No response needed',
};

const when = new Intl.DateTimeFormat('en-AU', { day: 'numeric', month: 'short' });

function Row(props: { readonly item: DrawnItem; readonly list: NotificationsProps }): ReactElement {
  const { item, list } = props;
  const [at, door] = [item.closedAt ?? item.raisedAt, doorOf(item)];
  const open = door.to === 'task' ? list.onOpenTask : list.onOpenConversation;
  return (
    <a
      className={`nt__row nt__row--${bandOf(item)}`}
      href={(door.to === 'task' ? list.taskHref : list.conversationHref)(door.key, door.messageId)}
      onClick={(event) => {
        follow(event, (how) => open(door.key, how, door.messageId));
      }}
    >
      <KindMark reason={item.reason} />
      <span className="nt__body">
        <span className="nt__text">{door.text}</span>
        <span className="nt__meta">
          <span className="nt__on">{REASON[item.reason]}</span>{' '}
          <time className="nt__when" dateTime={at}>
            {when.format(new Date(at))}
          </time>
        </span>
      </span>
    </a>
  );
}

/** Closed items, kept for the record, folded under one line that states their count. */
function ClosedTail(props: {
  readonly items: readonly DrawnItem[];
  readonly list: NotificationsProps;
}): ReactElement | null {
  if (props.items.length === 0) return null;
  return (
    <details className="nt__closed">
      <summary className="nt__summary">{`${String(props.items.length)} closed: answered and kept`}</summary>
      {props.items.map((item) => (
        <Row key={item.id} item={item} list={props.list} />
      ))}
    </details>
  );
}

function Group(props: {
  readonly group: InboxGroup;
  readonly heads: boolean;
  readonly list: NotificationsProps;
}): ReactElement {
  const { group, list } = props;
  return (
    <section className="nt__grp">
      <GroupHead group={group} onOpenClient={list.onOpenClient} />
      {(['owe', 'fyi'] as const).map((band) => {
        const rows = group.items.filter((item) => bandOf(item) === band);
        if (rows.length === 0) return null;
        return (
          <div key={band} className={`nt__band nt__band--${band}`}>
            {props.heads ? <p className="nt__bh">{BAND_HEAD[band]}</p> : null}
            {rows.map((item) => (
              <Row key={item.id} item={item} list={list} />
            ))}
          </div>
        );
      })}
      <ClosedTail items={group.items.filter((item) => bandOf(item) === 'done')} list={list} />
    </section>
  );
}

/** A tab's figure, plain muted text, drawn only when there is something to count. */
const badge = (count: number): ReactElement | null =>
  count > 0 ? <span className="cbadge cbadge--plain">{count}</span> : null;

interface Pane {
  readonly tab: (typeof TABS)[number];
  readonly groups: readonly InboxGroup[];
}

function Panes(props: {
  readonly panes: readonly Pane[];
  readonly selected: InboxTab;
  readonly list: NotificationsProps & { readonly name: string };
}): ReactElement {
  return (
    <>
      {props.panes.map(({ tab, groups }) => {
        const heads = bandHeads(groups);
        return (
          <TabPanel key={tab.id} name={props.list.name} tab={tab.id} selected={props.selected}>
            <div className="nt__pane">
              {groups.length === 0 ? <Empty look="inline" title={tab.empty} /> : null}
              {groups.map((group) => (
                <Group key={group.ref.key} group={group} heads={heads} list={props.list} />
              ))}
            </div>
          </TabPanel>
        );
      })}
    </>
  );
}

/** The filter chosen: the address's when it asks for another, else the reader's, through every live change. */
function useFilter(show: InboxFilter = 'all') {
  const [held, setHeld] = useState({ asked: show, filter: show });
  const { filter } = held.asked === show ? held : { filter: show };
  return [filter, (next: InboxFilter) => setHeld({ asked: show, filter: next })] as const;
}

/** One kind of entry, by group, its closed ones folded as everywhere. */
function FilteredList(props: {
  readonly filter: Exclude<InboxFilter, 'all' | 'tasks'>;
  readonly list: NotificationsProps;
}): ReactElement {
  const groups = groupsOf(filtered(props.list.items, props.filter), undefined, props.list.groupOf);
  return (
    <div className="nt__pane">
      {liveCount(groups) === 0 ? <Empty look="inline" title={EMPTY_FILTER[props.filter]} /> : null}
      {groups.map((group) => (
        <Group key={group.ref.key} group={group} heads={false} list={props.list} />
      ))}
    </div>
  );
}

/** The one list the panel and `/inbox/` both draw. */
function NotificationsList(props: NotificationsProps & { readonly name: string }): ReactElement {
  const { unreadTasks } = props;
  const [filter, setFilter] = useFilter(props.show);
  const panes = panesOf(props);
  const nothing = panes.every((pane) => pane.groups.length === 0);
  if (props.owedCount === 0 && nothing && (unreadTasks ?? []).length === 0) {
    return (
      <Empty
        title="Nothing is waiting on you."
        description="Assignments, decisions and mentions land here and stay until they are dealt with."
      />
    );
  }
  const shown = unreadTasks === undefined ? 'all' : filter;
  return (
    <div className="nt">
      {props.owedCount > 0 ? (
        <p className="nt__sum">
          <b>{props.owedCount}</b> owed a response
        </p>
      ) : null}
      {unreadTasks === undefined ? null : (
        <FilterRow items={props.items} tasks={unreadTasks} value={shown} onChange={setFilter} />
      )}
      {/* What the filter hides was not shown, so it is not marked (#4059). */}
      <MarkAllRead items={filtered(props.items, shown)} onMarkAllRead={props.onMarkAllRead} />
      {shown === 'all' ? <Tabbed list={props} panes={panes} /> : null}
      {shown === 'tasks' ? <UnreadTasks {...props} tasks={unreadTasks ?? null} /> : null}
      {shown === 'all' || shown === 'tasks' ? null : <FilteredList filter={shown} list={props} />}
    </div>
  );
}

const panesOf = (props: NotificationsProps): readonly Pane[] =>
  TABS.map((tab) => ({ tab, groups: groupsOf(props.items, tab.id, props.groupOf) }));

/** Everything, under its two tabs. */
function Tabbed({
  list: props,
  panes,
}: {
  readonly list: NotificationsProps & { readonly name: string };
  readonly panes: readonly Pane[];
}): ReactElement {
  const [selected, setSelected] = useState<InboxTab>('owed');
  return (
    <>
      <div className="nt__tabs">
        <TabStrip
          label="Notifications"
          name={props.name}
          selected={selected}
          onSelect={(id) => {
            setSelected(id === 'info' ? 'info' : 'owed');
          }}
          tabs={panes.map(({ tab, groups }) => ({
            id: tab.id,
            label: tab.label,
            badge: badge(tab.id === 'owed' ? props.owedCount : liveCount(groups)),
          }))}
        />
      </div>
      <Panes panes={panes} selected={selected} list={props} />
    </>
  );
}

export function NotificationsPanel(props: NotificationsProps): ReactElement {
  return <NotificationsList {...props} name="notifications" />;
}

/** `/me/notifications/`: the panel's list in full-page form, one list and one owed count. */
export function InboxPage(props: NotificationsProps): ReactElement {
  return (
    <main className="inbox">
      {/* The page's own name, for a reader without the shell; the shell's title shows it once (#2595). */}
      <h1 className="inbox__head visually-hidden">My notifications</h1>
      <NotificationsList {...props} name="inbox" />
    </main>
  );
}
