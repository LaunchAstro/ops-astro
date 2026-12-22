// SPDX-License-Identifier: AGPL-3.0-only
//
// C71 team chat, the web half: the Team panel's conversations from the two
// chat reads, sent through the chat commands, kept live on the tab's one
// stream (C4). Nothing here decides who may read what: both reads filter by
// membership on the server, and every refusal is the server's, said whole.
//
// `chat.conversations` lists the reader's conversations; `chat.messages` reads each one. The
// list is read again on every `board` signal (the server signals a conversation's members there
// when a message is written) and after each of the reader's own commands. A conversation's
// messages are read again when its own topic, `conversation:<uuid>`, signals, and whenever the
// list shows a changed history or membership. The list supplies marker-only updates.
// A reaction also refreshes its room on success. The visible 30-second floor and
// tab return cover missed signals for followed rooms.
//
// Team and Chat follow the open conversations first, then the most recently active,
// up to the limit in `chat-messages.ts`. A conversation past the cap still moves
// through the list. `closed` on a topic (the reader left, or was removed) re-reads the list,
// which shows a group left read-only; a change re-reads a group it shows departed as such.

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import type { DirectThread, GroupThread } from '@launchastro/ui';
import type { ChatConversationsResult } from '../../../../../packages/core-wire/src/index.ts';
import { isUnavailable, type OperationsClient } from '../../operations/client.ts';
import { pathTo } from '../../routes.ts';
import { BOARD } from '../../data/board-live.ts';
import { hubOf } from '../../data/live.ts';
import { commandOf } from './commands.ts';
import { useChatCommands, type ChatRun } from './chat-commands.ts';
import type { Talk } from './outbox.ts';
import { useChatList } from './chat-list.tsx';
import {
  ChatMessages,
  departed,
  readMarker,
  stale,
  timeOf,
  type Listed,
  type Held,
} from './chat-messages.ts';

export interface ChatModel {
  readonly list: Listed;
  readonly held: Held;
  readonly retryList: (() => void) | undefined;
  readonly follow: NonNullable<Talk['follow']>;
  /** The first list and each of its conversations' messages have answered; unavailable is not. */
  readonly settled: boolean;
  readonly run: ChatRun;
  /** Reads one conversation's messages again: a reaction changes them, never the list. */
  readonly reread: ChatMessages['reread'];
}

interface LocalList {
  readonly client: OperationsClient;
  readonly grantKey: string;
  readonly list: Listed | 'unavailable';
}

/** Outside the shell, the screen owns its list and the newest answer wins. */
function useChatReads(client: OperationsClient, grantKey: string) {
  const shared = useChatList();
  const [own, setOwn] = useState<LocalList>();
  const latest = useRef(0);
  const reload = useCallback(() => {
    const generation = ++latest.current;
    setOwn((was) => (was?.list === 'unavailable' ? undefined : was));
    void client.read<ChatConversationsResult>('chat.conversations', {}).then((answer) => {
      if (generation !== latest.current) return answer;
      setOwn((was) => {
        if (isUnavailable(answer)) {
          if (was?.client === client && was.grantKey === grantKey) return was;
          return { client, grantKey, list: 'unavailable' };
        }
        const listed = 'value' in answer ? answer.value?.conversations : undefined;
        return { client, grantKey, list: Array.isArray(listed) ? listed : 'none' };
      });
      return answer;
    });
  }, [client, grantKey]);
  const sharedMessages = shared?.messages;
  const messages = useMemo(
    () => sharedMessages ?? new ChatMessages(client, reload),
    [client, reload, sharedMessages],
  );
  useEffect(() => {
    if (sharedMessages !== undefined) return;
    reload();
    const stop = hubOf(client).follow(BOARD, reload);
    return () => {
      latest.current += 1;
      stop();
    };
  }, [client, reload, sharedMessages]);
  const local = own?.client === client && own.grantKey === grantKey ? own.list : null;
  const failed = shared ? shared.state.outcome === 'unavailable' : local === 'unavailable';
  const list = shared ? shared.listed : local === 'unavailable' ? null : local;
  useLayoutEffect(() => messages.listed(list), [messages, list]);
  const held = useSyncExternalStore(messages.subscribe, messages.snapshot);
  const refresh = shared?.reload ?? reload;
  const retryList = list === null && failed ? refresh : undefined;
  return { messages, held, list, reload: refresh, retryList };
}

/** The reader's conversations as the panel's host holds them; `say` hears a failed command's words. */
export function useChat(
  client: OperationsClient,
  grantKey: string,
  say: (because: string | null) => void,
  requested: string | null = null,
): ChatModel {
  const { list, messages, held, reload, retryList } = useChatReads(client, grantKey);
  useLayoutEffect(
    () => (requested === null ? undefined : messages.follow({ conversationId: requested })),
    [messages, requested],
  );

  const follow = useMemo(() => messages.panelFollow(), [messages]);
  const settledRef = useRef(false);
  if (list === null) settledRef.current = false;
  else if (
    list === 'none' ||
    list.every(({ conversationId: id }) => held[id] !== undefined && held[id] !== 'unavailable')
  ) {
    settledRef.current = true;
  }

  const run = useChatCommands(client, grantKey, reload, say, (id) =>
    Array.isArray(list) ? list.find((view) => view.conversationId === id)?.joinedAt : undefined,
  );

  return {
    list,
    held,
    retryList,
    settled: settledRef.current,
    run,
    reread: messages.reread,
    follow,
  };
}

/** Only link to a reply editor while its root is in the current read. */
function editAddress(
  thread: DirectThread | GroupThread | undefined,
  conversation: string | undefined,
  parentId: string | undefined,
): string | null {
  if (thread === undefined || conversation === undefined) return null;
  const query = new URLSearchParams({ conversation });
  if (parentId !== undefined) {
    if (!thread.messages.some((one) => one.id === parentId && !one.parentId)) return null;
    query.set('thread', parentId);
  }
  return `${pathTo('agency:chat')}?${query}`;
}

function histories(list: ChatConversationsResult['conversations'], heldById: Held, me: string) {
  const threads: DirectThread[] = [];
  const groups: GroupThread[] = [];
  for (const view of list) {
    const held = heldById[view.conversationId];
    if (!held || held === 'unavailable') continue;
    if (held.joinedAt !== view.joinedAt || held.departed !== departed(view)) continue;
    // Nothing from before the reader's current join (a rejoin is a new window), as the
    // server serves. A departed view draws a read asked since the list showed it departed,
    // while that read agrees with it, all read: no marker is kept there to clear its unread.
    const since = timeOf(view.joinedAt) ?? -Infinity;
    const left = departed(view);
    const archive = held.departed && !stale(view, held) ? held.messages : [];
    const messages = left ? archive : held.messages.filter((m) => Date.parse(m.at) >= since);
    const lastRead = left ? (messages.at(-1)?.at ?? null) : readMarker(view, held);
    const readable = { lastRead, messages };
    const other = view.members.find((id) => id !== me);
    if (view.kind === 'direct' && other !== undefined) threads.push({ with: other, ...readable });
    else if (view.kind !== 'direct') {
      const { conversationId: id, members } = view;
      const name = view.name ?? 'A group you left';
      groups.push({ id, name, members, canManage: view.canManage, left, ...readable });
    }
  }
  return { threads, groups };
}

/** Draw only the histories held for this membership. The server decides who can manage a group. */
export function talkOf(chat: ChatModel, me: string): Talk | null {
  const { list } = chat;
  if (list === null || list === 'none') return null;
  const { threads, groups } = histories(list, chat.held, me);
  const directWith = (person: string): string | undefined =>
    list.find((view) => view.kind === 'direct' && view.members.includes(person))?.conversationId;
  return {
    threads,
    groups,
    follow: chat.follow,
    hasDirect: (person) => directWith(person) !== undefined,
    awaitingArchive: (id) => {
      const held = chat.held[id];
      if (held !== undefined && held !== 'unavailable') return false;
      const view = list.find((one) => one.conversationId === id);
      return view?.kind === 'group' && view.joinedAt === null && departed(view);
    },
    chatHref: ({ to, parentId }) => {
      const group = groups.find((one) => one.id === to);
      const thread = group ?? threads.find((one) => one.with === to);
      const conversation = group?.id ?? directWith(to);
      return group?.left ? null : editAddress(thread, conversation, parentId);
    },
    onMarkRead: (person, upTo) => {
      const conversationId = directWith(person);
      if (conversationId !== undefined) void chat.run('chat.mark_read', { conversationId, upTo });
    },
    onSend: (person, body) => {
      void chat.run('chat.send_direct', { teammateId: person, body });
    },
    onGroup: (action) => {
      void chat.run(...commandOf(action));
    },
  };
}
