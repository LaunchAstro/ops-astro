// SPDX-License-Identifier: AGPL-3.0-only
//
// The side-chat tab row's writes (MP-7-11, CS-7.30, #2209 C), spread into `COMMAND_SURFACE` in
// `surface.ts`, at its line cap, where the list and the allowance read stand before them.
//
// Each is the owner's own conversation under `conversation:write`, with no agent entry: the
// handler locks the caller's own row and asks the grant again (`conversation-tabs.ts`).

import type { CommandDeclaration } from './surface-declaration.ts';
import { declare, read } from './surface-builders.ts';

const CONVERSATION_COLLECTION = 'conversation';

/** A write to the caller's own conversation, named by `conversationId`. */
const ON_ONES_OWN = {
  collection: CONVERSATION_COLLECTION,
  targetsExistingRecord: false,
  untargetedIdentifiers: ['conversationId'],
} as const;

export const CONVERSATION_TAB_SURFACE: readonly CommandDeclaration[] = [
  declare('conversation.rename', 'write', ON_ONES_OWN),
  declare('conversation.set_scope', 'write', ON_ONES_OWN),
  // CS-7.30: the drawer's model picker, under the list's rule (the owner's own, holding
  // `conversation:write`; API-1 names that grant). Only its own audit event; no agent entry.
  read('conversation.models', CONVERSATION_COLLECTION, { authority: ['conversation:write'] }),
  declare('conversation.set_model', 'write', ON_ONES_OWN),
  // #2209 C: a thread off the tab row and back, under the rename's rule. Each audited.
  declare('conversation.archive', 'write', ON_ONES_OWN),
  declare('conversation.unarchive', 'write', ON_ONES_OWN),
];
