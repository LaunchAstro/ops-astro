// SPDX-License-Identifier: AGPL-3.0-only
//
// What hosted mail has waiting for each class of recipient, and holding it back for good.
//
// Mail waits in five places: an invitation act no mail has answered, a first-password link owed,
// a password reset asked for, an inbox notice nobody was told of by email, and a message already
// prepared in `ops.mail_jobs`. The worker finds the first four by reading those rows, however old
// they are. So holding mail back is a row written beside each one, of the kind a mail that failed
// leaves behind: the worker's own checks then find nothing to send, on this pass and every later
// one, whatever the release switch says. A person's new act (Send again, a new invitation, a new
// notice) is a new row and goes as usual.

import {
  toldAtOnce,
  INBOX_REASONS,
  type AdminConnection,
  type BusinessId,
} from '../../packages/core-records/src/index.ts';
import { INVITATION_SEND_ACTS } from '../../packages/core-custody/src/broker-invitation.ts';
import { NOTHING_SENT } from '../../packages/core-custody/src/email-class.ts';
import { GATE_LETS_SEND } from '../../packages/core-custody/src/invitation-rows.ts';
import {
  recordMailObservation,
  type MailJob,
} from '../../packages/core-custody/src/mail-authority.ts';
import {
  LIVE,
  OWED,
  PASSWORD_LINK_TOKENS_MOST,
  UNSENT,
} from '../../packages/core-custody/src/password-link-rows.ts';

type Query = AdminConnection['execute'];

/** The classes a release names, one at a time. There is no word for both. */
export const RELEASE_CLASSES = ['staff', 'client'] as const;
export type ReleaseClass = (typeof RELEASE_CLASSES)[number];

/** One kind of mail for one class: counts and an age, never whose it is. */
export interface MailWaiting {
  readonly recipient_class: ReleaseClass;
  readonly kind: string;
  /** Still good: it would go once the class is released. Notices are an upper bound. */
  readonly waiting: number;
  /** How many emails those make: a person's daily notices are one. */
  readonly mails: number;
  /** Run out, taken back or shut out by the first-client gate: it does not go as it stands. */
  readonly stopped: number;
  readonly oldest_minutes: number | null;
}

/** The evidence a held-back mail leaves. It is in neither list of proven-unsent faults, so nothing retries it. */
export const WITHHELD = 'mail_withheld';

const INVITED = `case when i.client_id is null then 'staff' else 'client' end`;
/** The worker's own rule (`isStaff`): an active team membership, and everyone else is a client. */
const PERSON = (business: string, person: string): string =>
  `case when exists (select 1 from public.memberships m where m.business_id = ${business}
     and m.person_id = ${person} and m.active and m.role_key in ('owner', 'admin', 'member'))
   then 'staff' else 'client' end`;
const RESETTING = `case when exists (select 1 from public.person_logins l
     where l.business_id = r.business_id and l.login_id = r.login_id and l.active
       and ${PERSON('l.business_id', 'l.person_id')} = 'staff') then 'staff' else 'client' end`;
const NOTIFIED = PERSON('i.business_id', 'i.recipient_person_id');

/** The acts of an invitation aliased `i` that no mail has answered, as the send counts them. */
const unanswered = (acts: string): string => `((select count(*) from public.audit_events a
     where a.business_id = i.business_id and a.subject_record_id = i.id and a.outcome = 'applied'
       and a.command = any(${acts}::text[]))
   - (select count(*) from public.enrolment_tokens t
       where t.business_id = i.business_id and t.invitation_id = i.id))::int`;
const RESET_WAITS = 'r.token_id is null and r.handled_at is null';
/** An inbox item aliased `i`, no reply (#4056), the worker may still email, now or once its person can read it. */
const noticeWaits = (unsent: string): string => `i.work_state = 'open' and i.owed
   and i.reason <> 'reply' and not exists (select 1 from public.inbox_attention s
     where s.business_id = i.business_id and s.item_id = i.id)
   and coalesce((select a.state = 'failed' and a.evidence = any(${unsent}::text[])
     from public.inbox_delivery_attempts a
    where a.business_id = i.business_id and a.item_id = i.id and a.channel = 'email'
    order by a.observed_seq desc limit 1), true)`;
const LINKS = `public.first_password_links f
   join public.login_provisions p on p.business_id = f.business_id and p.id = f.provision_id
   join public.invitations i on i.business_id = p.business_id and i.id = p.invitation_id`;

/** Every kind waiting, for one class or both. `$2` and `$3` are the places `OWED` reads. */
export async function mailWaiting(
  query: Query,
  only?: ReleaseClass,
): Promise<readonly MailWaiting[]> {
  return await query<MailWaiting>(
    `select recipient_class, kind, count(*) filter (where good)::int as waiting,
        count(distinct mail) filter (where good)::int as mails,
        count(*) filter (where not good)::int as stopped,
        floor(extract(epoch from clock_timestamp() - min(since) filter (where good)) / 60)::int
          as oldest_minutes
       from (
         select ${INVITED} as recipient_class, 'invitation' as kind,
                i.state = 'pending' and i.expires_at > clock_timestamp() and ${GATE_LETS_SEND} as good,
                i.id::text as mail, i.created_at as since
           from public.invitations i where i.state <> 'accepted' and ${unanswered('$5')} > 0
         union all
         select ${INVITED}, 'password', ${LIVE}, f.id::text, f.created_at from ${LINKS} where ${OWED}
         union all
         select ${RESETTING}, 'reset', r.requested_at > clock_timestamp() - interval '30 minutes',
                r.login_id::text, r.requested_at
           from public.password_reset_requests r where ${RESET_WAITS}
         union all
         select ${NOTIFIED},
                case when i.reason = any($6::text[]) then 'notice_at_once' else 'notice_daily' end, true,
                case when i.reason = any($6::text[]) then i.id else i.recipient_person_id end::text,
                i.raised_at
           from public.inbox_items i where ${noticeWaits('$4')}
         union all
         select j.recipient_class, case j.kind when 'inbox' then 'notice_prepared' else j.kind end,
                j.expires_at > clock_timestamp(), j.id::text, j.created_at
           from ops.mail_jobs j
          where j.state in ('pending', 'dispatching') and j.kind <> 'owner_test'
       ) as each_one
      where $1::text is null or recipient_class = $1
      group by recipient_class, kind order by recipient_class, kind`,
    [
      only ?? null,
      UNSENT,
      PASSWORD_LINK_TOKENS_MOST,
      [...NOTHING_SENT],
      INVITATION_SEND_ACTS,
      INBOX_REASONS.filter((reason) => toldAtOnce(reason)),
    ],
  );
}

/**
 * Answer an invitation's acts with links nobody holds, each already run out and older than every
 * real one, so a link in somebody's mailbox stays the newest and keeps working. `keepOne` leaves
 * one act owed on an invitation still open: whoever pressed Send again five times, one mail goes.
 */
async function holdInvitations(query: Query, only: ReleaseClass, keepOne: boolean): Promise<void> {
  await query(
    `with owed as (
       select i.business_id, i.id, i.created_at, ${unanswered('$2')}
              - case when $3::boolean and i.state = 'pending' and i.expires_at > clock_timestamp()
                     then 1 else 0 end as acts
         from public.invitations i where ${INVITED} = $1
     ), answered as (
       insert into public.enrolment_tokens
         (business_id, id, invitation_id, token_hash, created_at, expires_at)
       select business_id, gen_random_uuid(), id,
              encode(sha256(uuid_send(gen_random_uuid()) || uuid_send(gen_random_uuid())), 'hex'),
              created_at, created_at
         from owed cross join generate_series(1, acts)
       returning business_id, id, invitation_id
     )
     insert into public.invitation_delivery_attempts
       (business_id, id, invitation_id, token_id, state, evidence, observed_at)
     select business_id, gen_random_uuid(), invitation_id, id, 'failed', $4::text, clock_timestamp()
       from answered`,
    [only, INVITATION_SEND_ACTS, keepOne, WITHHELD],
  );
}

/** The same for a first-password link: a spent token on its present generation, never mailed. */
async function holdPasswordLinks(query: Query, only: ReleaseClass): Promise<void> {
  await query(
    `with answered as (
       insert into public.password_reset_tokens (business_id, id, login_id, token_hash,
              created_at, expires_at, spent_at, link_id, link_generation)
       select f.business_id, gen_random_uuid(), f.login_id,
              encode(sha256(uuid_send(gen_random_uuid()) || uuid_send(gen_random_uuid())), 'hex'),
              stamp.at, stamp.at + interval '1 second', stamp.at, f.id, f.generation
         from ${LINKS} cross join (select clock_timestamp() as at) stamp
        where ${INVITED} = $1 and ${OWED}
       returning business_id, id
     )
     insert into public.first_password_link_attempts
       (business_id, id, token_id, state, evidence, observed_at)
     select business_id, gen_random_uuid(), id, 'failed', $4::text, clock_timestamp()
       from answered`,
    [only, UNSENT, PASSWORD_LINK_TOKENS_MOST, WITHHELD],
  );
}

/** End what an earlier release prepared. One that may have gone already is held for a person to look at. */
async function holdPrepared(query: Query, only: ReleaseClass): Promise<void> {
  const jobs = await query<MailJob & { readonly business_id: BusinessId }>(
    `select * from ops.mail_jobs where recipient_class = $1 and state in ('pending', 'dispatching')
      order by business_id, id for update`,
    [only],
  );
  for (const job of jobs) {
    const unsure = job.state === 'dispatching' || job.uncertain_since !== null;
    // oxlint-disable-next-line no-await-in-loop -- one message and its evidence at a time, in lock order
    await query(
      `update ops.mail_jobs set state = $3, ciphertext = null, needs_attention = $4,
              updated_at = clock_timestamp() where business_id = $1 and id = $2`,
      [job.business_id, job.id, unsure ? 'held' : 'cancelled', unsure],
    );
    // oxlint-disable-next-line no-await-in-loop -- as above
    await recordMailObservation({ businessId: job.business_id, query }, job, {
      state: 'failed',
      evidence: unsure ? 'mail_held' : WITHHELD,
    });
  }
}

/**
 * Hold back everything waiting for one class, inside the release's own transaction and under its
 * gate lock with no pass running, so no worker is between its check and its send. With
 * `sendWaiting` only what must never go is held: acts on invitations that ran out or were taken
 * back, and every act past the first on one still open.
 */
export async function holdWaiting(
  query: Query,
  only: ReleaseClass,
  sendWaiting: boolean,
): Promise<void> {
  await holdInvitations(query, only, sendWaiting);
  if (sendWaiting) return;
  await holdPrepared(query, only);
  await holdPasswordLinks(query, only);
  await query(
    `update public.password_reset_requests r set handled_at = clock_timestamp()
      where ${RESET_WAITS} and ${RESETTING} = $1`,
    [only],
  );
  await query(
    `insert into public.inbox_delivery_attempts
       (business_id, id, item_id, channel, state, evidence, observed_at)
     select i.business_id, gen_random_uuid(), i.id, 'email', 'failed', $3::text, clock_timestamp()
       from public.inbox_items i where ${NOTIFIED} = $1 and ${noticeWaits('$2')}`,
    [only, [...NOTHING_SENT], WITHHELD],
  );
}
