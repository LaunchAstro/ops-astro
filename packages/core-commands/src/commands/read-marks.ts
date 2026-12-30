// SPDX-License-Identifier: AGPL-3.0-only
//
// `task.mark_read` and `inbox.mark_read` (#4055): the reader says what they were
// shown, and their own mentions in it close (`core-records/src/inbox/news.ts`).
// A task's also moves their own marker on it, which its unread is counted from
// (#4058, `core-records/src/inbox/task-unread.ts`).
// Either also says the task was opened, which closes its assignment (#4070); with
// no `upTo` that is all `task.mark_read` says.
// Both are self-scoped: no grant is asked, only the caller's own entries move,
// and neither is audited, as a chat's read marker is not (CS-7.25).
//
// Staff only, by a person. A client's person is refused at the door, and an
// agent acting for somebody marks nothing seen for them. A task the caller
// cannot read, one of another business, a conversation, a trashed task and an
// unknown identifier get the one NOT_FOUND, so a refusal does not tell whether
// the task exists. A body that names no task is told which field is missing
// (#4271). The caller's standing is read again under the access lock, shared, so
// a revocation committed before it refuses and a later one waits.

import {
  closeListedNews,
  closeOpenedAssignment,
  closeTaskMentions,
  isUuid,
  moveTaskMark,
  readPositionOf,
  readsTaskNow,
  type TenantQuery,
} from '../../../core-records/src/index.ts';
import { isInternalReader } from '../reads/tasks.ts';
import { standsNow } from './chat.ts';
import type { CommandContext } from './context.ts';
import { applied, refused, type HandlerOutcome } from './outcome.ts';
import { refuseCommand, refuseNotFound } from './refusal.ts';

const RECORD_FIXES: readonly string[] = ['Send recordId as the task’s identifier.'];
const UP_TO_FIXES: readonly string[] = [
  'Send upTo as the newest message you were shown, its posted_at exactly as task.read gave it, or leave it out when you only opened the task.',
];
const AUDIENCE_FIXES: readonly string[] = [
  'Send audience as internal or client, the messages shown, or leave it out for both.',
];
/** More than one screen of entries; a caller with more sends them in turns. */
const ITEMS_AT_ONCE = 500;
const ITEM_FIXES: readonly string[] = [
  `Send itemIds as a list of up to ${String(ITEMS_AT_ONCE)} entry identifiers from inbox.read.`,
];

const readsAsStaff = ({ session }: CommandContext): boolean =>
  isInternalReader(session.roleKey) && session.credentialScope === undefined;

export async function markTaskRead(
  tx: TenantQuery,
  context: CommandContext,
  recordId: unknown,
  upTo: unknown,
  audience: unknown,
): Promise<HandlerOutcome> {
  if (!readsAsStaff(context)) return refused(refuseNotFound());
  if (typeof recordId !== 'string')
    return refused(refuseCommand('FIELD_VALUE_INVALID', ['recordId'], RECORD_FIXES));
  const position = upTo === undefined ? null : readPositionOf(upTo);
  if (position === undefined)
    return refused(refuseCommand('FIELD_VALUE_INVALID', ['upTo'], UP_TO_FIXES));
  const shown = audience ?? null;
  if (shown !== null && shown !== 'internal' && shown !== 'client')
    return refused(refuseCommand('FIELD_VALUE_INVALID', ['audience'], AUDIENCE_FIXES));
  const lost = await standsNow(tx, context, null);
  if (lost !== undefined) return refused(lost);
  const { personId } = context.session;
  if (!(await readsTaskNow(tx, personId, recordId))) return refused(refuseNotFound());
  await closeOpenedAssignment(tx, personId, recordId);
  if (position !== null) {
    const seen = { taskId: recordId, upTo: position, audience: shown } as const;
    await moveTaskMark(tx, personId, seen);
    await closeTaskMentions(tx, personId, seen);
  }
  return applied(null, null, { recordId });
}

export async function markEntriesRead(
  tx: TenantQuery,
  context: CommandContext,
  itemIds: unknown,
): Promise<HandlerOutcome> {
  if (!readsAsStaff(context)) return refused(refuseNotFound());
  if (
    !Array.isArray(itemIds) ||
    itemIds.length > ITEMS_AT_ONCE ||
    !itemIds.every((id): id is string => isUuid(id))
  )
    return refused(refuseCommand('FIELD_VALUE_INVALID', ['itemIds'], ITEM_FIXES));
  const lost = await standsNow(tx, context, null);
  if (lost !== undefined) return refused(lost);
  const closed = await closeListedNews(tx, context.session.personId, itemIds);
  return applied(null, null, { closed });
}
