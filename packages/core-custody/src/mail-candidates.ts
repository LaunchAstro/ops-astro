// SPDX-License-Identifier: AGPL-3.0-only
import {
  INBOX_REASONS,
  readableNow,
  toldAtOnce,
  type InboxReason,
  type TenantQuery,
} from '../../core-records/src/index.ts';
import { DAY_MS, NOTHING_SENT } from './email-class.ts';
import { INVITATION_SEND_ACTS } from './broker-invitation.ts';
import type { EmailTiming } from './email-timing.ts';

/** Items that may still be emailed: open, owed, unseen, and no email that may have gone. */
const DUE = `select i.id, i.recipient_person_id as recipient, i.reason, i.raised_at
   from public.inbox_items i
  where i.business_id = $1 and i.work_state = 'open' and i.owed
    and not exists (select 1 from public.inbox_attention s
                     where s.business_id = i.business_id and s.item_id = i.id)
    and coalesce((select a.state = 'failed' and a.evidence = any($2::text[])
                    from public.inbox_delivery_attempts a
                   where a.business_id = i.business_id and a.item_id = i.id
                     and a.channel = 'email'
                   order by a.observed_seq desc limit 1), true)
    and ($3::integer is null or (
      exists (select 1 from public.records r
        where r.business_id = i.business_id and r.id = i.subject_record_id
          and ${readableNow('i.recipient_person_id', 'i.raised_at')})
      and exists (select 1 from public.person_identifiers p
        where p.business_id = i.business_id and p.person_id = i.recipient_person_id
          and p.kind = 'email' and p.review_state = 'confirmed')
    ))
    and ($3::integer is null or (i.reason = any($4::text[])) = $5)
    and ($6::text[] is null or case when exists (select 1 from public.memberships m
      where m.business_id = i.business_id and m.person_id = i.recipient_person_id and m.active
        and m.role_key in ('owner', 'admin', 'member')) then 'staff' else 'client' end = any($6))
    and ($3::integer is null or $5 or not exists (
      select 1 from public.inbox_delivery_attempts a
        join public.inbox_items batched on batched.business_id = a.business_id and batched.id = a.item_id
        join public.records r on r.business_id = batched.business_id and r.id = batched.subject_record_id
      where a.business_id = i.business_id and a.channel = 'email' and a.state = 'asked'
        and batched.recipient_person_id = i.recipient_person_id and a.evidence like 'batch:daily%'
        and a.observed_at > clock_timestamp() - make_interval(secs => $7::double precision / 1000)
        and not exists (select 1 from public.inbox_delivery_attempts f
          where f.business_id = a.business_id and f.item_id = a.item_id and f.channel = 'email'
            and f.observed_seq > a.observed_seq and f.state = 'failed' and f.evidence = any($2::text[]))
    ))`;

/** One oldest eligible item represents each person before the bounded daily limit is applied. */
const DAILY = `select * from (
  select distinct on (recipient) * from (${DUE}) due order by recipient, raised_at, id
) people order by raised_at, id limit $3`;

/**
 * Pending, live invitations whose applied `invitation.create` and `invitation.resend` acts outnumber
 * their enrolment tokens: an act no send has answered yet. The send counts the same two under the
 * invitation's lock (`broker-invitation.ts`), so this only chooses whom to try.
 */
const OWED = `select i.id
   from public.invitations i
  where i.business_id = $1 and i.state = 'pending' and i.expires_at > clock_timestamp()
    and (select count(*) from public.audit_events a
          where a.business_id = i.business_id and a.subject_record_id = i.id
            and a.outcome = 'applied' and a.command = any($2::text[]))
      > (select count(*) from public.enrolment_tokens t
          where t.business_id = i.business_id and t.invitation_id = i.id)
    and ($4::text[] is null or case when i.client_id is null then 'staff' else 'client' end = any($4))
  order by i.created_at, i.id`;

/** Whom this pass tries: the due items told at once, or the people waiting for the day's email. */
export async function whomToTry(
  tx: TenantQuery,
  timing: EmailTiming,
  kind: 'at_once' | 'daily',
  limit: number | null,
): Promise<string[]> {
  const query =
    kind === 'daily' && limit !== null ? DAILY : `${DUE} order by raised_at, id limit $3`;
  const due = await tx.query<{
    readonly id: string;
    readonly recipient: string;
    readonly reason: InboxReason;
  }>(query, [
    tx.businessId,
    [...NOTHING_SENT],
    limit,
    INBOX_REASONS.filter((reason) => toldAtOnce(reason)),
    kind === 'at_once',
    timing.mail.recipientClasses ?? null,
    timing.dayMs ?? DAY_MS,
  ]);
  if (kind === 'daily') {
    return [...new Set(due.filter((row) => !toldAtOnce(row.reason)).map((row) => row.recipient))];
  }
  const now: string[] = [];
  for (const row of due) {
    if (
      toldAtOnce(row.reason) ||
      // oxlint-disable-next-line no-await-in-loop
      (await timing.preferences.choice(tx, row.recipient, row.reason)) === 'instant'
    ) {
      now.push(row.id);
    }
  }
  return now;
}

export async function owedInvitationIds(
  tx: TenantQuery,
  limit: number | null,
  classes: readonly string[] | undefined,
): Promise<string[]> {
  return (
    await tx.query<{ id: string }>(`${OWED} limit $3`, [
      tx.businessId,
      INVITATION_SEND_ACTS,
      limit,
      classes ?? null,
    ])
  ).map((row) => row.id);
}
