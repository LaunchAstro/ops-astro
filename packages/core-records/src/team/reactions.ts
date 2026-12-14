// SPDX-License-Identifier: AGPL-3.0-only
import { THREAD_ROOT_READABLE } from './thread-visibility.ts';
import type { TenantQuery } from '../tenancy/database.ts';
import { chatsNow } from '../inbox/access.ts';

export interface ReactionCount {
  readonly emoji: string;
  readonly count: number;
  readonly mine: boolean;
}

export const REACTION_EMOJI: readonly string[] = ['👍', '❤️', '😂', '🎉', '👀', '🚀'];

/** A live message in the caller's current conversation window, without its content. */
export async function reactionConversation(
  tx: TenantQuery,
  messageId: string,
  personId: string,
): Promise<string | undefined> {
  const rows = await tx.query<{ readonly id: string }>(
    `select r.id from public.records c
       join public.record_types t on t.business_id = c.business_id and t.id = c.record_type_id
        and t.key = 'task_comment'
       join public.records r on r.business_id = c.business_id and r.id = c.uuid_4
        and r.deleted_at is null
       join public.record_types rt on rt.business_id = r.business_id and rt.id = r.record_type_id
        and rt.key = 'team_conversation'
       join public.team_conversation_members m on m.business_id = r.business_id
        and m.conversation_id = r.id and m.person_id = $3 and m.left_at is null
      where c.business_id = $1 and c.id = $2 and c.deleted_at is null
        and c.ts_1 >= m.joined_at and ${THREAD_ROOT_READABLE} and ${chatsNow('m.person_id')}`,
    [tx.businessId, messageId, personId],
  );
  return rows[0]?.id;
}

/** Desired state, under the conversation lock: repeating either intent changes nothing. */
export async function setReaction(
  tx: TenantQuery,
  messageId: string,
  personId: string,
  emoji: string,
  present: boolean,
): Promise<void> {
  if (present) {
    await tx.query(
      `insert into public.chat_reactions (business_id, message_id, person_id, emoji)
       values ($1, $2, $3, $4) on conflict do nothing`,
      [tx.businessId, messageId, personId, emoji],
    );
  } else {
    await tx.query(
      `delete from public.chat_reactions
        where business_id = $1 and message_id = $2 and person_id = $3 and emoji = $4`,
      [tx.businessId, messageId, personId, emoji],
    );
  }
}

/** Used only inside the membership-filtered message query. Departed readers see no activity. */
export const MESSAGE_REACTIONS = `case when m.left_at is null then coalesce((
  select jsonb_agg(jsonb_build_object('emoji', counted.emoji, 'count', counted.n, 'mine', counted.mine)
                   order by counted.emoji)
    from (select cr.emoji, count(*)::int as n, bool_or(cr.person_id = m.person_id) as mine
            from public.chat_reactions cr
           where cr.business_id = c.business_id and cr.message_id = c.id
           group by cr.emoji) counted
), '[]'::jsonb) else '[]'::jsonb end`;
