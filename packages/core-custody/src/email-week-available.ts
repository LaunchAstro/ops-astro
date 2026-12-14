// SPDX-License-Identifier: AGPL-3.0-only
import { WEEK_MS } from './email-class.ts';

/** The discovery copy of classOf/windowSpent; the sending broker still locks and rechecks. */
export function clientWeekAvailable(nothingSent: string): string {
  return `(i.reason <> 'client_comment' or exists (
    select 1 from public.records source_comment
      join public.actors author on author.business_id = source_comment.business_id
        and author.id::text = source_comment.data ->> 'author'
    where source_comment.business_id = i.business_id and source_comment.id = i.fact_id
      and i.fact_kind = 'record' and author.kind = 'person'
  ) or not exists (
    select 1 from public.records subject
      join public.records mailed on mailed.business_id = subject.business_id and mailed.uuid_7 = subject.uuid_7
      join public.inbox_items previous on previous.business_id = mailed.business_id and previous.subject_record_id = mailed.id
      join public.inbox_delivery_attempts a on a.business_id = previous.business_id and a.item_id = previous.id
    where subject.business_id = i.business_id and subject.id = i.subject_record_id
      and a.channel = 'email' and a.state = 'asked' and a.evidence like '%class:relationship'
      and a.observed_at > clock_timestamp() - make_interval(secs => ${WEEK_MS}::double precision / 1000)
      and not exists (select 1 from public.inbox_delivery_attempts f
        where f.business_id = a.business_id and f.item_id = a.item_id and f.channel = 'email'
          and f.observed_seq > a.observed_seq and f.state = 'failed' and f.evidence = any(${nothingSent}::text[]))
  ))`;
}
