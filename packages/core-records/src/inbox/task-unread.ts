// SPDX-License-Identifier: AGPL-3.0-only
//
// A task's messages a member of staff has not seen (#4058, spec #4047), and the
// marker that says which they have (`task_read_marks`).
//
// A person is part of a task they made, are assigned to, wrote in or were
// mentioned in, derived at every read and stored nowhere. Of those tasks the read
// answers only the ones they can read now, by the grants walked in its own
// statement as the inbox walks them, and only where something waits: messages by
// others after their marker, or an open mention. A trashed task, one whose access
// ended and one of another business give no row, so neither title nor count.

import { REACH } from './access.ts';
import { mapTicketCondition } from '../tasks/wayfinder.ts';
import type { TenantQuery } from '../tenancy/database.ts';

export interface UnreadTask {
  readonly recordId: string;
  readonly key: string;
  readonly title: string | null;
  /** Others' messages after the reader's marker. */
  readonly unread: number;
  /** The reader's open mentions there, as Notifications counts them. */
  readonly mentions: number;
  /** The first message that waits, which a link opens. */
  readonly firstMessageId: string;
}

const typeOf = (key: string): string =>
  `(select id from public.record_types where business_id = $1 and key = '${key}')`;

/** The tasks person $2 is part of, each found on an index of its own. */
const PART_OF = `
  me as (
    select id from public.actors where business_id = $1 and person_id = $2 and kind = 'person'),
  part as (
    select t.id from public.records t
     where t.business_id = $1 and t.record_type_id = ${typeOf('task')} and t.uuid_2 = $2
       and t.deleted_at is null
    union
    select e.subject_record_id from public.audit_events e
     where e.business_id = $1 and e.actor_id in (select id from me)
       and e.command = 'task.create' and e.outcome = 'applied'
    union
    select w.uuid_1 from public.records w
     where w.business_id = $1 and w.record_type_id = ${typeOf('task_comment')}
       and w.uuid_2 in (select id from me) and w.uuid_1 is not null and w.deleted_at is null
    union
    select i.subject_record_id from public.inbox_items i
     where i.business_id = $1 and i.recipient_person_id = $2 and i.reason = 'mention'
       and i.work_state = 'open'
    union
    select i.subject_record_id from public.inbox_items i
     where i.business_id = $1 and i.recipient_person_id = $2 and i.reason = 'mention'
       and i.work_state = 'cleared')`;

/** Whether staff person $2 reads task `r` now, as `HELD` (`read.ts`) judges an item's task. */
const READS = `((select business from reach) or r.id = any((select records from reach)::uuid[])
    or r.uuid_7 = any((select parties from reach)::uuid[])
    or (r.uuid_4 = any((select records from reach)::uuid[]) and ${mapTicketCondition('r')}))`;

/**
 * Newest first. Counted per task from its own messages, so the work follows the
 * person's tasks and never the business's messages.
 */
const UNREAD_TASKS = `${REACH},${PART_OF}
  select r.id as "recordId", r.txt_1 as key, r.txt_4 as title, u.unread, m.mentions,
         coalesce(u.first, m.first)::text as "firstMessageId"
    from part
    join public.records r on r.business_id = $1 and r.id = part.id
     and r.record_type_id = ${typeOf('task')} and r.deleted_at is null
    join public.businesses b on b.business_id = $1 and b.id = $1
    left join public.task_read_marks k
      on k.business_id = $1 and k.person_id = $2 and k.task_id = r.id
   cross join lateral (
      select count(*)::int as unread, (array_agg(c.id order by c.ts_1, c.id))[1] as first,
             max(c.ts_1) as newest
        from public.records c
        left join public.actors a on a.business_id = c.business_id and a.id = c.uuid_2
       where c.business_id = $1 and c.record_type_id = ${typeOf('task_comment')}
         and c.uuid_1 = r.id and c.deleted_at is null and a.person_id is distinct from $2
         and c.ts_1 > greatest(b.task_unread_since,
               case when c.txt_2 = 'client' then k.client_read_at else k.internal_read_at end)) u
   cross join lateral (
      select count(*)::int as mentions, (array_agg(i.fact_id order by i.raised_at, i.id))[1] as first,
             max(i.raised_at) as newest
        from public.inbox_items i
       where i.business_id = $1 and i.recipient_person_id = $2 and i.subject_record_id = r.id
         and i.work_state = 'open' and i.owed and i.reason = 'mention') m
   where (select internal from reach) and ${READS} and (u.unread > 0 or m.mentions > 0)
   order by greatest(u.newest, m.newest) desc, r.id`;

/** The reader's own tasks where something waits. Staff only: anybody else has none. */
export async function readUnreadTasks(
  tx: TenantQuery,
  personId: string,
): Promise<readonly UnreadTask[]> {
  return await tx.query<UnreadTask>(UNREAD_TASKS, [tx.businessId, personId]);
}

/**
 * Each audience's marker goes to the newest message there at or before the time
 * shown, never to that time itself: a time in the future then covers what stands
 * now and nothing written later, which is stamped past it (`writeComment`).
 */
const MOVE_TASK_MARK = `
  insert into public.task_read_marks as held
    (business_id, task_id, person_id, internal_read_at, client_read_at)
  select $1, $3::uuid, $2::uuid, shown.internal, shown.client
    from (select max(c.ts_1) filter (where c.txt_2 is distinct from 'client') as internal,
                 max(c.ts_1) filter (where c.txt_2 = 'client') as client
            from public.records c
           where c.business_id = $1 and c.record_type_id = ${typeOf('task_comment')}
             and c.uuid_1 = $3::uuid and c.deleted_at is null and c.ts_1 <= $4::timestamptz
             and ($5::text is null or c.txt_2 = $5::text)) shown
   where shown.internal is not null or shown.client is not null
  on conflict (business_id, person_id, task_id) do update
     set internal_read_at = greatest(held.internal_read_at, excluded.internal_read_at),
         client_read_at = greatest(held.client_read_at, excluded.client_read_at)`;

/**
 * Move the reader's own marker on a task to what they were shown, in the audience
 * shown (both when null). The caller has judged that the reader may read the task.
 */
export async function moveTaskMark(
  tx: TenantQuery,
  personId: string,
  shown: {
    readonly taskId: string;
    readonly upTo: { readonly at: Date };
    readonly audience: 'internal' | 'client' | null;
  },
): Promise<void> {
  await tx.query(MOVE_TASK_MARK, [
    tx.businessId,
    personId,
    shown.taskId,
    shown.upTo.at.toISOString(),
    shown.audience,
  ]);
}
