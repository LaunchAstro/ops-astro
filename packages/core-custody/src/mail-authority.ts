// SPDX-License-Identifier: AGPL-3.0-only
import {
  isStaff,
  lockAccess,
  lockLoginFactors,
  readableNow,
  recordDeliveryAttempt,
  type TenantQuery,
} from '../../core-records/src/index.ts';
import { GATE_LETS_SEND, recordAttempt as invitationAttempt } from './invitation-rows.ts';
import { LIVE, recordAttempt as passwordAttempt } from './password-link-rows.ts';
import { holdItem } from './email-item-lock.ts';
import { mailAddressDigest } from './mail-outbox.ts';
import { holdResetMail, resetMailAllowed } from './reset-mail-authority.ts';
import { recoveryMailDetails } from './owner-recovery-mail-rows.ts';
import { activeWorker } from './worker-standing.ts';

export interface MailJob {
  readonly id: string;
  readonly kind: 'invitation' | 'password' | 'reset' | 'recovery' | 'inbox' | 'owner_test';
  readonly source_id: string | null;
  readonly token_id: string | null;
  readonly item_ids: readonly string[];
  readonly worker_actor_id: string;
  readonly recipient_class: 'staff' | 'client' | 'owner_test';
  readonly address_digest: string;
  readonly payload_digest: string;
  readonly ciphertext: string | null;
  readonly state: string;
  readonly attempts: number;
  readonly generation: number;
  readonly first_possible_at: Date | null;
  readonly uncertain_since: Date | null;
  readonly expires_at: Date;
  readonly message_id: string | null;
}

/** Locks remain held through the provider call. Revocation that wins first prevents dispatch. */
export async function holdMailAuthority(tx: TenantQuery, job: MailJob): Promise<boolean> {
  await lockAccess(tx, 'shared');
  if (job.kind === 'invitation') {
    await tx.query(
      'select id from public.invitations where business_id = $1 and id = $2 for update',
      [tx.businessId, job.source_id],
    );
  } else if (job.kind === 'password') {
    const [login] = await tx.query<{ subject: string }>(
      `select l.subject from public.first_password_links f
         join public.logins l on l.business_id = f.business_id and l.id = f.login_id
         join public.login_provisions p on p.business_id = f.business_id and p.id = f.provision_id
        where f.business_id = $1 and f.id = $2 for update of p`,
      [tx.businessId, job.source_id],
    );
    if (login === undefined) return false;
    await lockLoginFactors(tx, login.subject);
  } else if (job.kind === 'reset') {
    if (!(await holdResetMail(tx, job.source_id))) return false;
  } else if (job.kind === 'inbox') {
    for (const item of [...job.item_ids].toSorted()) {
      // oxlint-disable-next-line no-await-in-loop -- the same task/item order as the broker
      if (typeof (await holdItem(tx, item)) === 'string') return false;
    }
  }
  return await activeWorker(tx, job.worker_actor_id);
}

async function inboxAuthorityNow(tx: TenantQuery, job: MailJob): Promise<boolean> {
  const rows = await tx.query<{ address: string | null; recipient: string }>(
    `select i.recipient_person_id as recipient, (select value from public.person_identifiers p
               where p.business_id = $1 and p.person_id = i.recipient_person_id
                 and p.kind = 'email' and p.review_state = 'confirmed'
               order by p.last_observed_at desc, p.id limit 1) as address
       from public.inbox_items i
       join public.records r on r.business_id = i.business_id and r.id = i.subject_record_id
      where i.business_id = $1 and i.id = any($2::uuid[]) and i.work_state = 'open' and i.owed
        and not exists (select 1 from public.inbox_attention a where a.business_id = $1 and a.item_id = i.id)
        and ${readableNow('i.recipient_person_id', 'i.raised_at')}`,
    [tx.businessId, job.item_ids],
  );
  const first = rows[0];
  if (
    first === undefined ||
    ((await isStaff(tx, first.recipient)) ? 'staff' : 'client') !== job.recipient_class
  )
    return false;
  return (
    rows.length === job.item_ids.length &&
    rows.length > 0 &&
    rows.every(
      (row) => row.address !== null && mailAddressDigest(row.address) === job.address_digest,
    )
  );
}

/** Read after every lock wait, including the release gate; never reuse a pre-wait expiry read. */
export async function mailAuthorityNow(tx: TenantQuery, job: MailJob): Promise<boolean> {
  // The fixed intent/address is checked at the final gate.
  if (job.kind === 'owner_test') return true;
  if (job.kind === 'reset') return await resetMailAllowed(tx, job);
  if (job.kind === 'inbox') return await inboxAuthorityNow(tx, job);
  if (job.kind === 'recovery') {
    const owed = await recoveryMailDetails(tx, job.source_id, job.token_id);
    return owed !== undefined && mailAddressDigest(owed.address) === job.address_digest;
  }
  const query =
    job.kind === 'invitation'
      ? `select i.address from public.invitations i
         join public.enrolment_tokens t on t.business_id = i.business_id and t.invitation_id = i.id
        where i.business_id = $1 and i.id = $2 and t.id = $3 and t.spent_at is null
          and t.expires_at > clock_timestamp() and i.expires_at > clock_timestamp()
          and i.state = 'pending' and ${GATE_LETS_SEND}`
      : `select i.address from public.first_password_links f
         join public.password_reset_tokens t on t.business_id = f.business_id and t.link_id = f.id
         join public.login_provisions p on p.business_id = f.business_id and p.id = f.provision_id
         join public.invitations i on i.business_id = p.business_id and i.id = p.invitation_id
        where f.business_id = $1 and f.id = $2 and t.id = $3 and t.spent_at is null
          and t.expires_at > clock_timestamp() and t.link_generation = f.generation
          and f.completed_at is null and ${LIVE}`;
  const [row] = await tx.query<{ address: string }>(query, [
    tx.businessId,
    job.source_id,
    job.token_id,
  ]);
  return row !== undefined && mailAddressDigest(row.address) === job.address_digest;
}

/** Append the existing domain's evidence in the same transaction as queue settlement. */
export async function recordMailObservation(
  tx: TenantQuery,
  job: MailJob,
  seen: {
    readonly state: 'asked' | 'accepted' | 'delivered' | 'failed';
    readonly evidence: string;
  },
): Promise<void> {
  if (job.kind === 'invitation' && job.source_id !== null && job.token_id !== null) {
    await invitationAttempt(tx, { invitationId: job.source_id, tokenId: job.token_id }, seen);
  } else if ((job.kind === 'password' || job.kind === 'reset') && job.token_id !== null) {
    await passwordAttempt(tx, job.token_id, seen);
  } else if (job.kind === 'inbox') {
    for (const itemId of job.item_ids) {
      // oxlint-disable-next-line no-await-in-loop -- append in stable item order
      await recordDeliveryAttempt(tx, { itemId, channel: 'email', ...seen });
    }
  }
}
