// SPDX-License-Identifier: AGPL-3.0-only
import type { AssistantMessage } from '@launchastro/ui';
import type { ConversationReadResult } from '../../../../packages/core-wire/src/index.ts';
import { isRefusal, isUnavailable, type OperationsClient } from '../operations/client.ts';
import { READ_LINE, type Reopened } from './chats.ts';
import { replyLine } from './proposals.ts';

const PURGED = 'This conversation’s messages have been cleared; its wrap-up is at its address.';

/** `conversation.read`'s transcript as the drawer's lines, or a note once the body has purged. */
function linesOf(read: ConversationReadResult): AssistantMessage[] {
  if (read.messages === null) return [{ id: 'purged', role: 'note', body: PURGED, cites: [] }];
  const onTask = read.conversation.scope !== null;
  return read.messages.map((one) => ({
    id: `${READ_LINE}${one.id}`,
    cites: [],
    ...(one.role === 'person'
      ? { role: 'user', body: one.body }
      : { role: 'ai', ...replyLine(one.body, onTask, one.targets, read.sitePages) }),
  }));
}

/** One conversation read for a tab, or the server's reason it cannot be. */
export async function readOne(
  client: OperationsClient,
  conversationId: string,
): Promise<Reopened | string> {
  const answer = await client.read<ConversationReadResult>('conversation.read', {
    conversationId,
  });
  if (isUnavailable(answer)) return answer.because;
  if (isRefusal(answer)) return answer.fixes[0] ?? answer.code;
  const { conversation } = answer.value;
  return {
    conversationId,
    title: conversation.title,
    messages: linesOf(answer.value),
    taskId: conversation.scope?.id ?? null,
  };
}
