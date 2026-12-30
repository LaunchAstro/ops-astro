// SPDX-License-Identifier: AGPL-3.0-only
//
// Closing what a person has read (#4055, spec #4047). A mention, and a reply in
// a thread its recipient follows (#4056), is news: seeing its message closes it.
// The recipient's own entry is `cleared`, closed by them, and stamped seen, in
// the transaction of their own mark-read call. It closes by what that call says
// was shown, never by a send: a send moves the sender's marker past messages
// they may not have seen, and calls nothing here.
//
// An assignment is news too, once its task is opened (#4070), unless the task is
// an onboarding step whose move is awaited: that is owed until it is made
// (`onboarding/moves.ts`). Decisions, waiting runs, incidents and delete requests
// are owed: no statement here reaches one. Nor does any reach an entry its
// recipient could not be shown at that moment.
//
// Lock order: the entries, by id, then their attention rows. Two tabs marking
// at once, and a seen stamp beside either (`stampSeen`), therefore wait for each
// other and never in a ring.

import {
  chatItemReadable,
  IS_CONVERSATION,
  readableNow,
  replyStaff,
  taskAccess,
} from './access.ts';
import { NEWS } from './items.ts';
import type { ReadPosition } from '../team/read-position.ts';
import type { TenantQuery } from '../tenancy/database.ts';

/** Item `i` is an assignment its reader has done with once they open its task (#4070). */
const TOLD_ASSIGNMENT = `(i.reason = 'assignment' and i.fact_id = i.subject_record_id
       and not exists (select 1 from public.onboarding_steps s
         where s.business_id = i.business_id and s.task_id = i.subject_record_id
           and s.state = 'ready'))`;

/**
 * Close `person`'s open mentions and replies, or the entries `news` names, that the
 * clauses pick, as SQL: item `i`, its conversation or task `r`. `$1` is the business.
 */
export const closeMentions = (pick: {
  readonly person: string;
  readonly ctes?: string;
  readonly joins?: string;
  readonly news?: string;
  readonly where: string;
}): string => `with ${pick.ctes === undefined ? '' : `${pick.ctes},`}
  mine as (
    select i.id
      from public.inbox_items i
      join public.records r on r.business_id = i.business_id and r.id = i.subject_record_id
      ${pick.joins ?? ''}
     where i.business_id = $1 and i.recipient_person_id = ${pick.person}
       and i.work_state = 'open' and i.fact_kind = 'record'
       and ${pick.news ?? `i.reason in ${NEWS}`}
       and ${replyStaff(pick.person)} and ${pick.where}
     order by i.id
       for no key update of i
  ),
  closed as (
    update public.inbox_items i
       set work_state = 'cleared', closed_at = now(), closed_by_person_id = ${pick.person}
      from mine
     where i.business_id = $1 and i.id = mine.id and i.work_state = 'open'
    returning i.business_id, i.id, i.recipient_person_id
  ),
  stamped as (
    insert into public.inbox_attention (business_id, item_id, person_id)
    select business_id, id, recipient_person_id from closed
    on conflict (business_id, item_id) do nothing
  )
  select id from closed`;

/** Whether this is a live task here (never a conversation or another record) the person reads now. */
export async function readsTaskNow(
  tx: TenantQuery,
  personId: string,
  taskId: string,
): Promise<boolean> {
  const tasks = await tx.query(
    `select 1 from public.records r
       join public.record_types t on t.business_id = r.business_id and t.id = r.record_type_id
      where r.business_id = $1 and r.id = $2 and t.key = 'task'`,
    [tx.businessId, taskId],
  );
  return tasks.length > 0 && (await taskAccess(tx, personId, taskId)) === 'readable';
}

const TASK_MENTIONS = closeMentions({
  person: '$2::uuid',
  joins: `join public.records c on c.business_id = i.business_id and c.id = i.fact_id
       and c.uuid_1 = r.id`,
  // No two comments of a task written since #4055 share a time (`writeComment`).
  // One since deleted closes too: an old entry about it has nothing left to show.
  where: `r.id = $3::uuid and c.ts_1 <= $4::timestamptz
       and ($5::text is null or c.txt_2 = $5::text)
       and ${readableNow('$2::uuid', 'i.raised_at')}`,
});

/**
 * Close the reader's own mentions on a task's messages at or before the newest
 * one shown, in the audience shown (both when null). The caller has judged that
 * the reader may read the task.
 */
export async function closeTaskMentions(
  tx: TenantQuery,
  personId: string,
  shown: {
    readonly taskId: string;
    readonly upTo: ReadPosition;
    readonly audience: 'internal' | 'client' | null;
  },
): Promise<number> {
  const closed = await tx.query(TASK_MENTIONS, [
    tx.businessId,
    personId,
    shown.taskId,
    shown.upTo.at.toISOString(),
    shown.audience,
  ]);
  return closed.length;
}

const OPENED_ASSIGNMENT = closeMentions({
  person: '$2::uuid',
  news: TOLD_ASSIGNMENT,
  where: `r.id = $3::uuid and ${readableNow('$2::uuid', 'i.raised_at')}`,
});

/** The reader opened this task: close the entry that told them it is theirs. The caller has judged the read. */
export async function closeOpenedAssignment(
  tx: TenantQuery,
  personId: string,
  taskId: string,
): Promise<void> {
  await tx.query(OPENED_ASSIGNMENT, [tx.businessId, personId, taskId]);
}

const LISTED_NEWS = closeMentions({
  person: '$2::uuid',
  news: `(i.reason in ${NEWS} or ${TOLD_ASSIGNMENT})`,
  where: `i.id = any($3::uuid[]) and ${readableNow('$2::uuid', 'i.raised_at')}
       and (not ${IS_CONVERSATION} or ${chatItemReadable('$2::uuid')})`,
});

/**
 * Close the caller's own mentions, replies and assignments among these entries. Any other
 * identifier (an entry that is owed, somebody else's, another business's, an unknown
 * one) closes nothing and is not told apart.
 */
export async function closeListedNews(
  tx: TenantQuery,
  personId: string,
  itemIds: readonly string[],
): Promise<number> {
  const closed = await tx.query(LISTED_NEWS, [tx.businessId, personId, itemIds]);
  return closed.length;
}

/** A deleted message takes back the mentions and replies it raised; nobody closed them. */
export async function withdrawMentions(
  tx: TenantQuery,
  message: { readonly taskId: string; readonly commentId: string },
): Promise<void> {
  await tx.query(
    `update public.inbox_items set work_state = 'withdrawn', closed_at = now()
      where business_id = $1 and subject_record_id = $2 and work_state = 'open'
        and reason in ${NEWS} and fact_kind = 'record' and fact_id = $3`,
    [tx.businessId, message.taskId, message.commentId],
  );
}
