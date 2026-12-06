// SPDX-License-Identifier: AGPL-3.0-only
//
// The agent conversation's write operands (MP-7-11, CS-7.30, #2209 C), moved whole from
// `write-operands.ts` to keep it under its line cap; it spreads them back in.

import type { CommandName } from './command-names.ts';

/**
 * The operand kinds these use, a narrowing of `write-operands.ts`'s `Operand`. Archive's and
 * unarchive's thread is `id`, as `chat.leave`'s is: their one operand, so a request without it
 * is refused for its shape before the handler, not answered as a thread not found.
 */
type Spec = Readonly<Record<string, 'any' | 'id'>>;

export const CONVERSATION_OPERANDS: Readonly<Partial<Record<CommandName, Spec>>> = {
  'conversation.start': {
    body: 'any',
    title: 'any',
    subject: 'any',
    scope: 'any',
    model: 'any',
    page: 'any',
  },
  'conversation.message': { conversationId: 'any', body: 'any' },
  'conversation.rename': { conversationId: 'any', title: 'any' },
  'conversation.set_scope': { conversationId: 'any', page: 'any' },
  'conversation.set_model': { conversationId: 'any', model: 'any' },
  'conversation.archive': { conversationId: 'id' },
  'conversation.unarchive': { conversationId: 'id' },
};
