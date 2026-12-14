// SPDX-License-Identifier: AGPL-3.0-only
import {
  lockConversation,
  reactionConversation,
  REACTION_EMOJI,
  setReaction,
  type TenantQuery,
} from '../../../core-records/src/index.ts';
import type { CommandContext } from './context.ts';
import { applied, refused, type HandlerOutcome } from './outcome.ts';
import { refuseCommand, refuseNotFound } from './refusal.ts';
import { isInternalReader } from '../reads/tasks.ts';
import { standsNow } from './chat.ts';

export async function reactToMessage(
  tx: TenantQuery,
  context: CommandContext,
  messageId: string,
  emoji: unknown,
  present: unknown,
): Promise<HandlerOutcome> {
  const { session } = context;
  if (!isInternalReader(session.roleKey) || session.credentialScope !== undefined)
    return refused(refuseNotFound());
  if (typeof emoji !== 'string' || !REACTION_EMOJI.includes(emoji)) {
    return refused(
      refuseCommand('FIELD_VALUE_INVALID', ['emoji'], ['Choose a supported reaction.']),
    );
  }
  if (typeof present !== 'boolean') {
    return refused(
      refuseCommand('FIELD_VALUE_INVALID', ['present'], ['Send present as true or false.']),
    );
  }
  const conversationId = await reactionConversation(tx, messageId, session.personId);
  if (conversationId === undefined) return refused(refuseNotFound());
  await lockConversation(tx, conversationId);
  const lost = await standsNow(tx, context, null);
  if (lost !== undefined) return refused(lost);
  if ((await reactionConversation(tx, messageId, session.personId)) !== conversationId)
    return refused(refuseNotFound());
  await setReaction(tx, messageId, session.personId, emoji, present);
  return applied(conversationId, null, { conversationId, messageId });
}
