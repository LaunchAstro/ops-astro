// SPDX-License-Identifier: AGPL-3.0-only
//
// The team conversation reads (C71-D): the reader's conversations with their
// unread, and one conversation's messages. `chat:comment` is asked of the
// business by the catalogue row; within it, the reader's own membership is the
// filter inside each query (`core-records/src/team/conversations.ts`), so the
// owner and administrators read only their own. Staff only: anyone else is
// answered as for a thing they cannot see.

import {
  isUuid,
  listConversations,
  listChannels,
  readConversation,
  readConversationTypes,
  subjectsOf,
  type Session,
  type TenantQuery,
} from '../../../core-records/src/index.ts';
import type {
  ChatChannelsResult,
  ChatConversationsResult,
  ChatMessagesResult,
} from '../../../core-wire/src/index.ts';
import { invalid } from '../commands/operands.ts';
import { refuseNotFound, type CommandRefusal } from '../commands/refusal.ts';
import type { ReadRow } from './read-row.ts';
import { isInternalReader } from './tasks.ts';

export async function readChatChannels(
  tx: TenantQuery,
  session: Session,
): Promise<ChatChannelsResult | CommandRefusal> {
  if (!isInternalReader(session.roleKey)) return refuseNotFound();
  const types = await readConversationTypes(tx);
  return {
    ok: true,
    channels: types === undefined ? [] : await listChannels(tx, types, session.personId),
  };
}

export async function readChatConversations(
  tx: TenantQuery,
  session: Session,
): Promise<ChatConversationsResult | CommandRefusal> {
  if (!isInternalReader(session.roleKey)) return refuseNotFound();
  const types = await readConversationTypes(tx);
  return {
    ok: true,
    conversations:
      types === undefined
        ? []
        : await listConversations(tx, types, session.personId, subjectsOf(session)),
  };
}

export async function readChatMessages(
  tx: TenantQuery,
  session: Session,
  conversationId: string,
): Promise<ChatMessagesResult | CommandRefusal> {
  if (!isInternalReader(session.roleKey)) return refuseNotFound();
  const types = await readConversationTypes(tx);
  const read =
    types === undefined
      ? undefined
      : await readConversation(tx, types, conversationId, session.personId);
  return read === undefined ? refuseNotFound() : { ok: true, conversationId, ...read };
}

/** The chat rows of the read catalogue (`catalogue.ts`, kept under its line cap). */
export const CHAT_READS: {
  readonly [K in 'chat.conversations' | 'chat.channels' | 'chat.messages']: ReadRow<K>;
} = {
  'chat.conversations': {
    identifiers: [],
    parse: () => ({ ok: true, operands: {} }),
    spine: false,
    authority: 'declared',
    outsiderNotFound: true,
    serve: async (tx, session) => await readChatConversations(tx, session),
  },
  'chat.channels': {
    identifiers: [],
    parse: () => ({ ok: true, operands: {} }),
    spine: false,
    authority: 'declared',
    outsiderNotFound: true,
    serve: async (tx, session) => await readChatChannels(tx, session),
  },
  'chat.messages': {
    identifiers: ['conversationId'],
    parse: ({ conversationId }) =>
      isUuid(conversationId)
        ? { ok: true, operands: { conversationId } }
        : {
            ok: false,
            refusal: invalid(
              'conversationId',
              'Send conversationId as a conversation’s identifier.',
            ),
          },
    spine: false,
    authority: 'declared',
    outsiderNotFound: true,
    serve: async (tx, session, { conversationId }) =>
      await readChatMessages(tx, session, conversationId),
  },
};
