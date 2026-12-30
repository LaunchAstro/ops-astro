// SPDX-License-Identifier: AGPL-3.0-only
//
// Parts of the inbox read's statement (`read.ts`, moved whole for the line
// cap): what each row carries, and the closed page's part from conversations.

import { chatItemReadable, chatsNow, IS_CONVERSATION } from './access.ts';

/** An item's own columns, as `shown` carries them before trashed and held. */
export const COLUMNS: string = `i.id, i.business_id, i.recipient_person_id, i.subject_record_id, i.reason,
       i.fact_kind, i.fact_id, i.owed, i.work_state, i.raised_at, i.closed_at,
       i.closed_by_person_id`;

/**
 * The task's name and client, from the row whose access the same statement
 * derives, so no retype or rename committed after the check reaches the answer.
 * A team conversation (C71) is named by its kind and a group's name.
 */
export const NAMES: string = `r.txt_1 as task_key,
       case when ${IS_CONVERSATION} then r.txt_2 else r.txt_4 end as task_title,
       r.uuid_7 as client_id, ${IS_CONVERSATION} as conversation`;

/** The page's part from the reader's current conversations, each giving at most $3 of its newest. */
export const CHAT_PAGE: string = `
         union all
         (select h.*
            from public.team_conversation_members cm
            join public.records r on r.business_id = cm.business_id and r.id = cm.conversation_id
            cross join lateral (
              select ${COLUMNS}, ${NAMES}, r.deleted_at is not null as trashed, true as held
                from public.inbox_items i
               where i.business_id = r.business_id and i.recipient_person_id = $2
                 and i.subject_record_id = r.id and i.work_state <> 'open'
                 and i.raised_at >= cm.joined_at and ${chatItemReadable('$2')}
               order by i.closed_at desc, i.id desc
               limit $3) h
           where not (select business from reach) and cm.business_id = $1 and cm.person_id = $2
             and cm.left_at is null and ${chatsNow('$2')}
           order by h.closed_at desc, h.id desc
           limit $3)`;
