// SPDX-License-Identifier: AGPL-3.0-only
import {
  INBOX_REASONS,
  readableNow,
  toldAtOnce,
  type InboxReason,
  type TenantQuery,
} from '../../core-records/src/index.ts';
import { DAY_MS, WEEK_MS, NOTHING_SENT } from './email-class.ts';
import { INVITATION_SEND_ACTS } from './broker-invitation.ts';
import type { EmailTiming } from './email-timing.ts';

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

/** Items that may still be emailed: open, owed, unseen, and no email that may have gone. */
const DUE = `select i.id, i.recipient_person_id as recipient, i.reason, i.raised_at::text as raised_at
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
    and ($3::integer is null or $5 or not (i.reason = any($4::text[])))
    and ($3::integer is null or ${clientWeekAvailable('$2')})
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

interface Candidate {
  readonly id: string;
  readonly recipient: string;
  readonly reason: InboxReason;
  readonly raised_at: string;
}

async function candidatePage(
  tx: TenantQuery,
  timing: EmailTiming,
  kind: 'at_once' | 'daily',
  limit: number | null,
  after: Candidate | undefined,
  chosen: readonly string[],
  excluded: readonly { recipient: string; reason: InboxReason }[],
): Promise<readonly Candidate[]> {
  return await tx.query<Candidate>(
    `${DUE}
    and ($9::timestamptz is null or (i.raised_at, i.id) > ($9::timestamptz, $10::uuid))
    and not (i.recipient_person_id = any($11::uuid[]))
    and not exists (select 1 from jsonb_to_recordset($12::text::jsonb) as rejected(recipient uuid, reason text)
      where rejected.recipient = i.recipient_person_id and rejected.reason = i.reason)
    order by i.raised_at, i.id limit $8`,
    [
      tx.businessId,
      [...NOTHING_SENT],
      limit,
      INBOX_REASONS.filter((reason) => toldAtOnce(reason)),
      kind === 'at_once',
      timing.mail.recipientClasses ?? null,
      timing.dayMs ?? DAY_MS,
      limit === null ? null : 100,
      after?.raised_at ?? null,
      after?.id ?? null,
      chosen,
      JSON.stringify(excluded),
    ],
  );
}

/** Legacy unbounded discovery leaves daily preferences and windows to the sending broker. */
async function legacyTargets(
  tx: TenantQuery,
  timing: EmailTiming,
  kind: 'at_once' | 'daily',
): Promise<string[]> {
  const due = await candidatePage(tx, timing, kind, null, undefined, [], []);
  if (kind === 'daily')
    return [...new Set(due.filter((row) => !toldAtOnce(row.reason)).map((row) => row.recipient))];
  const now: string[] = [];
  for (const row of due) {
    if (
      toldAtOnce(row.reason) ||
      // oxlint-disable-next-line no-await-in-loop -- preferences may query this transaction
      (await timing.preferences.choice(tx, row.recipient, row.reason)) === 'instant'
    )
      now.push(row.id);
  }
  return now;
}

/**
 * Page past ineligible choices without spending an output slot. Memory is one page plus the
 * distinct choices examined. The transaction inherits the cloud pass deadline; the sending
 * broker rechecks each preference, authority and cap under its locks before reservation.
 */
export async function whomToTry(
  tx: TenantQuery,
  timing: EmailTiming,
  kind: 'at_once' | 'daily',
  limit: number | null,
): Promise<string[]> {
  if (limit === null) return await legacyTargets(tx, timing, kind);
  const targets = new Set<string>();
  const choices = new Map<string, boolean>();
  const excluded: { recipient: string; reason: InboxReason }[] = [];
  let after: Candidate | undefined;
  while (targets.size < limit) {
    // oxlint-disable-next-line no-await-in-loop -- keyset pages keep each database response bounded
    const page = await candidatePage(
      tx,
      timing,
      kind,
      limit,
      after,
      kind === 'daily' ? [...targets] : [],
      excluded,
    );
    for (const row of page) {
      const key = `${row.recipient}/${row.reason}`;
      let chosen = choices.get(key);
      if (chosen === undefined) {
        chosen = toldAtOnce(row.reason)
          ? kind === 'at_once'
          : // oxlint-disable-next-line no-await-in-loop -- preferences may query this transaction
            (await timing.preferences.choice(tx, row.recipient, row.reason)) ===
            (kind === 'at_once' ? 'instant' : 'daily_batch');
        choices.set(key, chosen);
        if (!chosen) excluded.push({ recipient: row.recipient, reason: row.reason });
      }
      if (chosen) targets.add(kind === 'daily' ? row.recipient : row.id);
      if (targets.size === limit) break;
    }
    if (page.length < 100) break;
    after = page.at(-1);
  }
  return [...targets];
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
