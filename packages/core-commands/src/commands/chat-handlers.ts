// SPDX-License-Identifier: AGPL-3.0-only
//
// Team chat's writes (C71-D direct, C71-G groups), spread into `HANDLERS` in
// `handlers.ts` (moved whole for the line cap). The mapped type answers here as
// it does there: a chat write added to the request union with no entry is a
// type error.

import type { TenantQuery } from '../../../core-records/src/index.ts';
import type { CommandContext } from './context.ts';
import type { CommandRequest } from './requests.ts';
import type { HandlerOutcome } from './outcome.ts';
import { reactToMessage } from './chat-reactions.ts';
import { markOwnRead, sendDirect } from './chat.ts';
import {
  changeGroupConversationMembers,
  joinChannel,
  leaveGroupConversation,
  renameGroupConversation,
  sendGroupMessage,
  startGroupConversation,
} from './chat-groups.ts';

type ChatName = Extract<CommandRequest['command'], `chat.${string}`>;
type RequestOf<K extends ChatName> = CommandRequest & { readonly command: K };

export const CHAT_HANDLERS: {
  readonly [K in ChatName]: (
    tx: TenantQuery,
    context: CommandContext,
    request: RequestOf<K>,
  ) => Promise<HandlerOutcome>;
} = {
  // C71-D: the sender and reader are the session's; a body names only the teammate or conversation.
  'chat.send_direct': (tx, context, chat) =>
    sendDirect(tx, context, chat.teammateId, chat.body, ...messageOptions(chat)),
  'chat.mark_read': (tx, context, chat) => markOwnRead(tx, context, chat.conversationId, chat.upTo),
  // C71-G. The creator, the sender and the leaver are the session's.
  'chat.start_group': (tx, context, request) =>
    startGroupConversation(tx, context, request.name, request.members, request.open),
  'chat.react': (tx, context, request) =>
    reactToMessage(tx, context, request.messageId, request.emoji, request.present),
  'chat.join': (tx, context, request) => joinChannel(tx, context, request.conversationId),
  'chat.send_group': (tx, context, request) =>
    sendGroupMessage(
      tx,
      context,
      request.conversationId,
      request.body,
      request.mentions,
      request.parentId,
    ),
  'chat.rename_group': (tx, context, request) =>
    renameGroupConversation(tx, context, request.conversationId, request.name, request.about),
  'chat.change_members': (tx, context, request) =>
    changeGroupConversationMembers(tx, context, request.conversationId, request),
  'chat.leave': (tx, context, request) =>
    leaveGroupConversation(tx, context, request.conversationId),
};

function messageOptions(request: {
  readonly mentions?: unknown;
  readonly parentId?: unknown;
}): readonly unknown[] {
  if (request.parentId !== undefined) return [request.mentions, request.parentId];
  return request.mentions === undefined ? [] : [request.mentions];
}
