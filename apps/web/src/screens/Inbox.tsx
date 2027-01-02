// SPDX-License-Identifier: AGPL-3.0-only
//
// `/inbox/` (MP-7-3, CS-7.39): the kit's InboxPage, the Notifications panel's
// list in full-page form, fed by INB-1's `inbox.read` and nothing else. It
// builds no second queue: the entries pass through as the read returned them,
// and the owed figure leaves out what the reader has opened or cleared, as the
// bell's does: an entry goes once it is opened (owner, 2 January 2027). What the read withholds is not in its answer, so it is
// never drawn or counted here. It follows the `board` topic, so a new
// notification appears without a reload.
//
// Rows group under the client each entry names: `inbox.read` names it only
// where the reader reaches that client, so an entry without one sits under
// the reader's own work. A client head opens that client in the Clients panel
// by the gesture law (CS-7.29): plain solos, Shift beside, and where no
// Clients panel has a tab the head is a link the application follows. The
// reader's own work is a name. A task row goes to the task's page; Shift
// opens it in the dock's Task panel beside the rest, where there is a dock.
// A chat mention opens the Chat page on its conversation. An entry about one
// message opens at that message (#4055). The filter Unread in tasks draws the
// sidebar's own list, whole, from `task.unread` (#4059); `?show=tasks` opens on it.

import type { ReactElement } from 'react';
import {
  InboxPage,
  NotificationsPanel,
  usePanelToolbar,
  INBOX_FILTERS,
  type InboxFilter,
  type InboxGroupRef,
  type InboxItem,
  type OpenHow,
} from '@launchastro/ui';
import type { InboxReadResult } from '../../../../packages/core-wire/src/index.ts';
import type { CallResult, OperationsClient } from '../operations/client.ts';
import { useRead } from '../data/use-read.ts';
import { hubOf } from '../data/live.ts';
import { BOARD } from '../data/board-live.ts';
import { nudgeBell } from '../data/dock-counts.ts';
import { useUnreadTasks } from '../data/task-unread.ts';
import { RecordState } from '../views/record-state.tsx';
import { clientsAt } from '../client-address.ts';
import { pathTo } from '../routes.ts';
import type { PanelId } from '../panels.ts';

/**
 * What the inbox needs of the dock task panel's host (the application's
 * `TaskPanelHost`): open a task beside the rest. Declared here so the inbox
 * does not import the panel host, which imports the task panel's own files.
 */
interface InboxPanelHost {
  readonly open: (taskKey: string, door: 'open', tab?: undefined, beside?: boolean) => void;
}

/** The group of an entry that names no client: the reader's own work. */
const OWN_WORK: InboxGroupRef = { key: 'own', name: 'Your work' };

/** Each entry's group, by the client the read named on it. */
function groupsByEntry(items: Inbox['items']): (item: { readonly id: string }) => InboxGroupRef {
  const refs = new Map(
    items.flatMap((entry) =>
      entry.client === undefined
        ? []
        : [
            [
              entry.id,
              {
                key: entry.client.clientId,
                name: entry.client.name,
                href: clientsAt(entry.client.clientId),
              },
            ] as const,
          ],
    ),
  );
  return (item) => refs.get(item.id) ?? OWN_WORK;
}

/** What follows the address when the entry is about one message (#4055): its page opens there. */
const at = (messageId: string | undefined): string =>
  messageId === undefined ? '' : `#${encodeURIComponent(messageId)}`;
const taskHref = (key: string, messageId?: string): string =>
  `${pathTo('agency:task-detail', { key })}${at(messageId)}`;
/** A mention's door: Chat, on the conversation and the message it was made in. */
const conversationAt = (conversationId: string, messageId?: string): string =>
  `${pathTo('agency:chat')}?conversation=${encodeURIComponent(conversationId)}${at(messageId)}`;

/** As many entries as `inbox.mark_read` takes at once. */
const ENTRIES_AT_ONCE = 500;

/** The entries named, marked read in turns; what stands is what the next read says. */
async function markRead(client: OperationsClient, itemIds: readonly string[]): Promise<void> {
  for (let from = 0; from < itemIds.length; from += ENTRIES_AT_ONCE) {
    // oxlint-disable-next-line no-await-in-loop -- in turns, and none after one that fails
    const answer = await client.mutate('inbox.mark_read', {
      itemIds: itemIds.slice(from, from + ENTRIES_AT_ONCE),
    });
    if (!('value' in answer)) return;
  }
}

/** In the reader's own words, done with: an assignment closes, any other entry is stamped seen. */
async function clear(client: OperationsClient, items: readonly InboxItem[]): Promise<void> {
  await Promise.all(
    items.map(async (item) => await client.mutate('inbox.seen', { itemId: item.id })),
  );
  const given = items.filter((item) => item.reason === 'assignment').map((item) => item.id);
  if (given.length > 0) await markRead(client, given);
}

interface Inbox {
  readonly items: InboxReadResult['inbox'];
  /** The entries owed and not opened or cleared yet, the bell's own figure. */
  readonly owed: number;
}

/** The one read, and the figure of what it shows that is owed and new. */
async function readInbox(client: OperationsClient): Promise<CallResult<Inbox>> {
  const listed = await client.read<InboxReadResult>('inbox.read', {});
  if (!('value' in listed)) return listed;
  const items = listed.value.inbox;
  const owed = items.filter((item) => item.counted && item.seenAt === null).length;
  return { ok: true, value: { items, owed } };
}

/** The inbox and its owed count, kept between pages for the grant (#2596). */
function useInboxRead(client: OperationsClient, grantKey: string) {
  return useRead<Inbox>({
    grantKey,
    run: async () => await readInbox(client),
    deps: [client],
    keep: 'inbox.read',
    // A new notification and the owed count arrive on the board topic (C4).
    live: { hub: hubOf(client), topic: () => BOARD },
  });
}

/** The filter an address asks for, `?show=`; any other word asks for none. */
const showOf = (address: string | undefined): InboxFilter | undefined => {
  const asked = new URL(address ?? '/', 'https://ops.example').searchParams.get('show');
  return INBOX_FILTERS.find((filter) => filter === asked);
};

interface InboxScreenProps {
  readonly client: OperationsClient;
  readonly grantKey: string;
  readonly navigate: (path: string) => void;
  readonly address?: string;
  /** The dock's own door, by the gesture law; absent where there is no dock. */
  readonly openPanel?: (id: PanelId, beside: boolean, place: string) => boolean;
  /** The dock's Task panel; absent where there is none. */
  readonly taskPanel?: InboxPanelHost;
}

export function InboxScreen(props: InboxScreenProps): ReactElement {
  const { client, navigate, openPanel, taskPanel } = props;
  const List = usePanelToolbar() === null ? InboxPage : NotificationsPanel;
  const { state, reload } = useInboxRead(client, props.grantKey);
  const unreadTasks = useUnreadTasks(client, props.grantKey);
  // Plain goes to the task's page; Shift opens it in the Task panel beside the
  // dock's open panels (CS-7.29), and without a dock goes to the page too.
  const onOpenTask = (key: string, how: OpenHow, messageId?: string): void => {
    if (how.beside && openPanel !== undefined && taskPanel !== undefined) {
      taskPanel.open(key, 'open', undefined, true);
    } else navigate(taskHref(key, messageId));
  };
  // A client or a conversation opens in its dock panel, or at its address without one.
  const openAt = (panel: 'clients' | 'team', place: string, how: OpenHow): void => {
    if (openPanel?.(panel, how.beside, place) !== true) navigate(place);
  };
  const onOpenClient = (id: string, how: OpenHow): void => openAt('clients', clientsAt(id), how);
  const onOpenConversation = (id: string, _how: OpenHow, messageId?: string): void =>
    navigate(conversationAt(id, messageId));
  const onClear = (items: readonly InboxItem[]): void => {
    void clear(client, items).then(() => {
      nudgeBell(client);
      reload();
      return null;
    });
  };
  // A live re-read keeps the list drawn, so the tab the person chose holds (C4 live-sync 4).
  return (
    <RecordState state={state} subject="inbox" onRetry={reload} keep>
      {(inbox) => (
        <List
          items={inbox.items}
          owedCount={inbox.owed}
          groupOf={groupsByEntry(inbox.items)}
          taskHref={taskHref}
          onOpenTask={onOpenTask}
          onOpenClient={onOpenClient}
          conversationHref={conversationAt}
          onOpenConversation={onOpenConversation}
          onClear={onClear}
          unreadTasks={unreadTasks}
          show={showOf(props.address)}
        />
      )}
    </RecordState>
  );
}
