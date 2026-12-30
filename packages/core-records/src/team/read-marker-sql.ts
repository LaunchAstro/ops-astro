// SPDX-License-Identifier: AGPL-3.0-only
import { chatItemReadable, inConversation, IS_CONVERSATION } from '../inbox/access.ts';
import { closeMentions } from '../inbox/news.ts';
import { conversationClock, messageTypeOf } from './conversation-clock.ts';
import { THREAD_ROOT_READABLE } from './thread-visibility.ts';

const messageInRoom = (type: string): string =>
  `c.business_id = m.business_id and c.record_type_id = ${type} and c.uuid_4 = m.conversation_id`;

const memberReads = (type: string): string => `
  ${messageInRoom(type)}
  and c.deleted_at is null and c.ts_1 >= m.joined_at
  and (m.left_at is null or c.ts_1 <= m.left_at) and ${THREAD_ROOT_READABLE}`;

export const MEMBER_READS: string = memberReads('$2');
export const MESSAGE_AUTHORS = `join public.actors a on a.business_id = c.business_id and a.id = c.uuid_2
         join public.people p on p.business_id = a.business_id and p.id = a.person_id`;

/**
 * A message's position, which a read marker is compared with: its millisecond (`ts_1`) plus, in
 * microseconds, its rank among that millisecond's live messages in write order (`created_at`,
 * `tasks/comments.ts`); no command trashes one, and none writes a thousand in one millisecond.
 */
export const POSITION = `c.ts_1 + interval '1 microsecond' * (select count(*) from public.records s
   where s.business_id = c.business_id and s.record_type_id = c.record_type_id
     and s.uuid_4 = c.uuid_4 and s.ts_1 = c.ts_1 and s.deleted_at is null
     and (s.created_at, s.id) <= (c.created_at, c.id))`;

const COMMENT = messageTypeOf('$1');
const CLOCK_MS = conversationClock('$1', '$2::uuid', COMMENT);
const REQUESTED = `date_trunc('milliseconds', $4::timestamptz)`;

// A reply to a root before this join could never have occupied a place in this
// reader's snapshot. Reserve every other place, even if a message or its root
// has since gone to trash, so an old receipt cannot cover a later arrival.
const TIE = `
  select c.business_id, c.record_type_id, c.uuid_4, c.ts_1, c.created_at, c.id,
         c.uuid_2, c.uuid_3, c.deleted_at, row_number() over posted as slot,
         count(*) filter (where not exists (
           select 1 from public.records root
            where root.business_id = c.business_id and root.id = c.uuid_3
              and root.record_type_id = c.record_type_id and root.uuid_4 = c.uuid_4
              and root.uuid_3 is null and root.ts_1 < m.joined_at
         )) over posted as possible
    from public.records c
   where ${messageInRoom(COMMENT)} and c.ts_1 = upto.ms
   window posted as (order by c.created_at, c.id rows unbounded preceding)`;

// Apply the snapshot bound before picking the last message the reader can see.
// A future receipt can reach at most the first physical slot at the clamped time.
const RECEIPT = `
  select ${POSITION}
    from (${TIE}) c
    ${MESSAGE_AUTHORS}
    join public.records r on r.business_id = c.business_id and r.id = c.uuid_4
   where r.deleted_at is null and ${IS_CONVERSATION} and ${memberReads(COMMENT)}
     and case when upto.ms = ${REQUESTED} then c.possible <= $5::int else c.slot = 1 end
   order by c.created_at desc, c.id desc limit 1`;

// A future time still covers earlier milliseconds when the clock falls between
// messages. A snapshot without a safe target keeps the prior marker, even null.
export const MOVE_READ_MARKER: string = `
  with upto as (
    select least(${REQUESTED}, ${CLOCK_MS}) as ms
  )
  update public.team_conversation_members m
     set last_read_at = greatest(m.last_read_at, case when $4::timestamptz is null
       then greatest(${CLOCK_MS}, upto.ms + interval '1 microsecond' * (
         select count(*) from public.records c
          where ${messageInRoom(COMMENT)} and c.deleted_at is null and c.ts_1 = upto.ms))
       else (${RECEIPT}) end,
       case when ${REQUESTED} > upto.ms then upto.ms end)
    from upto
   where m.business_id = $1 and m.conversation_id = $2 and m.person_id = $3 and m.left_at is null
   returning 1`;

/**
 * How many mentions wait for the reader (`$4`) in conversation `r` (#4057): their open entries,
 * held as `inbox.read` and `inbox.count` hold them, so the sidebar and the bell cannot differ. The
 * person is the parameter and never `m.person_id`: the rule has an `m` of its own.
 */
export const OPEN_MENTIONS: string = `(select count(*)::int from public.inbox_items i
   where i.business_id = r.business_id and i.recipient_person_id = $4::uuid
     and i.subject_record_id = r.id and i.work_state = 'open' and i.owed and i.reason = 'mention'
     and ${inConversation('$4::uuid', 'i.raised_at')} and ${chatItemReadable('$4::uuid')})`;

/**
 * The reader's own mentions and replies in what they say they were shown (#4055), by the
 * parameters of `MOVE_READ_MARKER` and, as $6, the thread shown: that thread's
 * root and replies, or with none the conversation's own messages, so a mention
 * inside a closed thread stays. It compares each message with the call's own
 * receipt and never with the marker, which a send moves past the unseen.
 */
export const CLOSE_SHOWN_MENTIONS: string = closeMentions({
  person: '$3::uuid',
  ctes: `upto as (select least(${REQUESTED}, ${CLOCK_MS}) as ms)`,
  joins: `cross join upto
      join public.team_conversation_members m on m.business_id = i.business_id
       and m.conversation_id = i.subject_record_id and m.person_id = i.recipient_person_id
       and m.left_at is null
      join public.records c on c.business_id = i.business_id and c.id = i.fact_id`,
  where: `r.id = $2::uuid and ${inConversation('$3::uuid', 'i.raised_at')} and ${memberReads(COMMENT)}
       and case when $6::uuid is null then c.uuid_3 is null else $6::uuid in (c.id, c.uuid_3) end
       and (c.ts_1 < upto.ms or (c.ts_1 = upto.ms and ${POSITION} <= (${RECEIPT})))`,
});
