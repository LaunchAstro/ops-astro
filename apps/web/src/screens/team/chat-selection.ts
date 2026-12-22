// SPDX-License-Identifier: AGPL-3.0-only
import { useLayoutEffect, useState } from 'react';
import type { ChatBinding, ChatPageProps, Teammate } from '@launchastro/ui';
import type { ChatConversationView } from '../../../../../packages/core-wire/src/index.ts';
import type { ChatMembers } from './chat-directory.tsx';
import { messageAddress } from './chat-links.ts';
import { talkOf, type ChatModel } from './chat.ts';

type Replies = NonNullable<ChatPageProps['replyDrafts']>;
interface Room {
  readonly joinedAt: string | null;
  readonly drafts: Replies;
}

// An existing pick must still belong to this room, including while its thread is closed.
// Only a temporary outage leaves the directory check unavailable.
function stillPresent(
  token: ChatBinding,
  room: ChatConversationView,
  people: ChatMembers['people'],
) {
  return (
    room.members.includes(token.id) &&
    (people === null || people.some((one) => one.personId === token.id && one.name === token.name))
  );
}

/** The grant-keyed Chat session owns only unsent edits. The outbox owns sends. */
function useReplies(
  chat: ChatModel,
  members: ChatMembers,
  view: ChatConversationView | undefined,
): Replies {
  const { you: me, people } = members;
  const [rooms] = useState(() => new Map<string, Room>());
  const room = view && rooms.get(view.conversationId);
  const drafts: Replies = room && room.joinedAt === view?.joinedAt ? room.drafts : new Map();
  useLayoutEffect(() => {
    const views = chat.list === 'none' || chat.list === null ? [] : chat.list;
    const byId = new Map(views.map((one) => [one.conversationId, one]));
    if (view?.members.includes(me)) {
      rooms.set(view.conversationId, { joinedAt: view.joinedAt, drafts });
    }
    for (const [id, entry] of rooms) {
      const member = byId.get(id);
      const history = chat.held[id];
      if (
        !member?.members.includes(me) ||
        entry.joinedAt !== member.joinedAt ||
        !history ||
        history === 'unavailable'
      ) {
        rooms.delete(id);
        continue;
      }
      for (const [root, draft] of entry.drafts) {
        if (!history.messages.some((one) => one.id === root && !one.parentId)) {
          entry.drafts.delete(root);
          continue;
        }
        const tokens = draft.tokens.filter((token) => stillPresent(token, member, people));
        if (tokens.length !== draft.tokens.length) entry.drafts.set(root, { ...draft, tokens });
      }
      if (entry.drafts.size === 0 && id !== view?.conversationId) rooms.delete(id);
    }
  }, [chat.list, chat.held, me, people, view, rooms, drafts]);
  return drafts;
}

function teammates(value: ChatMembers): readonly Teammate[] {
  if (value.people === null) return [];
  return value.people.map((person) => ({
    personId: person.personId,
    name: person.name,
    short: person.name.split(/\s/u)[0] ?? person.name,
    away: person.availability?.state === 'away' ? { reason: person.availability.reason } : null,
  }));
}

export function useChatSelection(chat: ChatModel, members: ChatMembers, requested: string | null) {
  const me = members.you;
  const people = teammates(members);
  const talk = talkOf(chat, me);
  const view =
    chat.list === null || chat.list === 'none'
      ? undefined
      : chat.list.find((one) => one.conversationId === requested);
  const other = view?.members.find((id) => id !== me);
  const group = talk?.groups.find((one) => one.id === requested);
  const direct = talk?.threads.find((one) => one.with === other);
  const isGroup = view !== undefined && view.kind !== 'direct';
  const name = isGroup
    ? (view.name ?? 'A channel you left')
    : (people.find((person) => person.personId === other)?.name ?? 'Teammate');
  const replyDrafts = useReplies(chat, members, view);
  const keepsMention = (token: ChatBinding) =>
    view !== undefined && stillPresent(token, view, members.people);
  const thread = isGroup ? group : direct;
  const copyLink = async (id: string): Promise<void> => {
    const message = thread?.messages.find((one) => one.id === id);
    if (message && view)
      await navigator.clipboard.writeText(
        messageAddress(location.origin, view.conversationId, message),
      );
  };
  return { view, other, group, thread, name, replyDrafts, people, keepsMention, copyLink };
}
