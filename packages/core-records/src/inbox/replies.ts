// SPDX-License-Identifier: AGPL-3.0-only
//
// Telling a thread's followers of a reply (#4056, spec #4047), in the reply's
// own transaction and under the lock its writer holds. A follower wrote the
// thread's first message or a reply in it: a person, never an agent, and staff
// now, never one of a client's people. The reply's author is told nothing, and
// one it mentions has the mention instead.
//
// Each must be able to read the reply at this moment, by the rule every inbox
// read asks again. Whoever cannot is passed over in silence: the reply is never
// refused for a follower, and no answer names or counts one.

import type { TenantQuery } from '../tenancy/database.ts';
import { IS_CONVERSATION, readableChatMessage, readableNow, staff } from './access.ts';

/** The reply `said` ($2), its task or conversation `r`, and `f`, one who wrote in its thread. */
const RAISE_REPLIES = `
  insert into public.inbox_items
    (business_id, id, recipient_person_id, subject_record_id, reason, fact_kind, fact_id, owed,
     raised_at)
  select said.business_id, gen_random_uuid(), f.person_id, r.id, 'reply', 'record', said.id, true,
         said.ts_1
    from public.records said
    join public.actors author on author.business_id = said.business_id and author.id = said.uuid_2
    join public.records r on r.business_id = said.business_id
     and r.id = coalesce(said.uuid_4, said.uuid_1)
   cross join lateral (
      select distinct wrote.person_id
        from public.records t
        join public.actors wrote on wrote.business_id = t.business_id and wrote.id = t.uuid_2
       where t.business_id = said.business_id and t.record_type_id = said.record_type_id
         and t.deleted_at is null and t.id <> said.id
         and (t.id = said.uuid_3 or t.uuid_3 = said.uuid_3)
         and wrote.kind = 'person' and wrote.person_id is not null) f
   where said.business_id = $1 and said.id = $2 and said.uuid_3 is not null
     and f.person_id is distinct from author.person_id and f.person_id <> all ($3::uuid[])
     and ${staff('f.person_id')} and ${readableNow('f.person_id', 'said.ts_1')}
     and (not ${IS_CONVERSATION} or ${readableChatMessage('f.person_id', 'said.id')})
   order by f.person_id
  on conflict (business_id, recipient_person_id, subject_record_id, reason, fact_kind, fact_id)
    where work_state = 'open' do nothing`;

/** Raise one `reply` for each follower of the thread `replyId` is in; none for a message. */
export async function raiseReplies(
  tx: TenantQuery,
  replyId: string,
  mentioned: readonly { readonly personId: string }[],
): Promise<void> {
  await tx.query(RAISE_REPLIES, [tx.businessId, replyId, mentioned.map((one) => one.personId)]);
}
