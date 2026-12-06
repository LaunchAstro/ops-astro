// SPDX-License-Identifier: AGPL-3.0-only
//
// #2209 C: a side-chat thread off the tab row and back, its owner's alone like
// every other write to it (AW-03). `conversation.archive` sets the thread's
// `archived_at`, so `conversation.list` leaves it out; nothing of the thread
// is removed, its address still opens it, and the wrap-up at quiet and the
// purge treat it as before. `conversation.unarchive` clears it, and the tab
// row places it by its last activity again. Neither is activity.
//
// A purged thread is archived and brought back all the same: the demo-data
// removal meets threads the sweep has already purged. While archived, the
// thread takes no message, title, page or model (`ARCHIVED`). Asking for the
// state it is already in is refused, naming it, and writes nothing.
//
// The answer names the conversation and its address only, as the tab row's
// other writes do.

import type { TenantQuery } from '../../../core-records/src/index.ts';
import type { CommandContext } from './context.ts';
import { conversationAddress } from './conversations.ts';
import { lockOwn } from './conversation-tabs.ts';
import { applied, refused, type HandlerOutcome } from './outcome.ts';
import { isCommandRefusal, refuseCommand } from './refusal.ts';

const ALREADY_ARCHIVED = refuseCommand(
  'TRANSITION_NOT_PERMITTED',
  [],
  ['This conversation is already archived.', 'Nothing to do; unarchive it to bring it back.'],
);

const NOT_ARCHIVED = refuseCommand(
  'TRANSITION_NOT_PERMITTED',
  [],
  ['This conversation is not archived; it is on the tab row already.', 'Nothing to do.'],
);

export interface ArchiveFields {
  readonly conversationId: unknown;
}

async function setArchived(
  tx: TenantQuery,
  context: CommandContext,
  fields: ArchiveFields,
  archive: boolean,
): Promise<HandlerOutcome> {
  const own = await lockOwn(tx, context, fields.conversationId);
  if (isCommandRefusal(own)) return refused(own);
  if (own.archived === archive) return refused(archive ? ALREADY_ARCHIVED : NOT_ARCHIVED);
  const conversationId = fields.conversationId as string;
  // Stamped at the transaction's clock: after the row lock, under it.
  await tx.query(
    `update conversations set archived_at = case when $3 then statement_timestamp() end
      where business_id = $1 and id = $2`,
    [tx.businessId, conversationId, archive],
  );
  return applied(null, null, { conversationId, address: conversationAddress(conversationId) });
}

/** `conversation.archive`: the owner's thread off the tab row, kept whole at its address. */
export async function archiveConversation(
  tx: TenantQuery,
  context: CommandContext,
  fields: ArchiveFields,
): Promise<HandlerOutcome> {
  return await setArchived(tx, context, fields, true);
}

/** `conversation.unarchive`: the owner's archived thread back on the tab row. */
export async function unarchiveConversation(
  tx: TenantQuery,
  context: CommandContext,
  fields: ArchiveFields,
): Promise<HandlerOutcome> {
  return await setArchived(tx, context, fields, false);
}
