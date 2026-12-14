// SPDX-License-Identifier: AGPL-3.0-only
import { senderFresh, type SenderReport } from '../../core-connectors/src/index.ts';
import type { BusinessId, Database, TenantQuery } from '../../core-records/src/index.ts';
import {
  holdMailAuthority,
  mailAuthorityNow,
  recordMailObservation,
  type MailJob,
} from './mail-authority.ts';
import { mailAddressDigest, type MailIdentity } from './mail-outbox.ts';
import type { MailCipher } from './mail-payload.ts';
import {
  decideMailRetry,
  MAIL_UNCERTAIN_MS,
  type MailDecision,
  type MailOutcome,
} from './mail-retry.ts';
import type { MailPassLease } from './mail-store.ts';

export interface MailTransport {
  sender(): Promise<SenderReport>;
  send(payload: string, jobId: string, deadline: number): Promise<MailOutcome>;
}

export interface MailDispatchSettings {
  readonly identity: MailIdentity;
  readonly ownerTestTo: string;
  readonly cipher: MailCipher;
  readonly provider: MailTransport;
}

function checkedPayload(
  job: MailJob,
  business: BusinessId,
  settings: MailDispatchSettings,
): string {
  if (job.ciphertext === null) throw new Error('Missing mail payload.');
  const payload = settings.cipher.open(
    { businessId: business, jobId: job.id },
    { ciphertext: job.ciphertext, digest: job.payload_digest },
  );
  const body = JSON.parse(payload) as Record<string, unknown>;
  if (
    Object.keys(body).toSorted().join(',') !== 'from,reply_to,subject,text,to' ||
    body['from'] !== `Ops Astro <${settings.identity.from}>` ||
    body['reply_to'] !== settings.identity.replyTo ||
    !Array.isArray(body['to']) ||
    body['to'].length !== 1 ||
    typeof body['to'][0] !== 'string' ||
    mailAddressDigest(body['to'][0]) !== job.address_digest ||
    (job.kind === 'owner_test' && body['to'][0] !== settings.ownerTestTo)
  ) {
    throw new Error('Mail payload does not match its authority.');
  }
  return payload;
}

async function settle(tx: TenantQuery, job: MailJob, decision: MailDecision): Promise<void> {
  const pending = decision.state === 'pending';
  const accepted = decision.state === 'accepted';
  await tx.query(
    `update ops.mail_jobs set state = $4,
      ciphertext = case when $5 then ciphertext else null end,
      next_at = coalesce($6::timestamptz, next_at), uncertain_since = $7,
      first_possible_at = case when $5 and $7::timestamptz is null then null else first_possible_at end,
      message_id = $8, needs_attention = $9, updated_at = clock_timestamp()
    where business_id = $1 and id = $2 and generation = $3 and state = 'dispatching'`,
    [
      tx.businessId,
      job.id,
      job.generation,
      decision.state,
      pending,
      pending ? new Date(decision.nextAt) : null,
      pending && decision.uncertainSince !== null
        ? new Date(decision.uncertainSince)
        : job.uncertain_since,
      accepted ? decision.messageId : null,
      decision.state === 'held' || (pending && job.attempts >= 4),
    ],
  );
  if (!pending)
    await recordMailObservation(tx, job, {
      state: accepted ? 'accepted' : 'failed',
      evidence: accepted ? `provider:${decision.messageId}` : `mail_${decision.state}`,
    });
}

async function payloadOrHold(
  tx: TenantQuery,
  job: MailJob,
  business: BusinessId,
  settings: MailDispatchSettings,
): Promise<string | undefined> {
  try {
    return checkedPayload(job, business, settings);
  } catch {
    await settle(tx, job, { state: 'held' });
    return undefined;
  }
}

async function deliverHeld(
  tx: TenantQuery,
  business: BusinessId,
  job: MailJob,
  settings: MailDispatchSettings,
  sender: SenderReport,
  deadline: number,
  allowed: boolean,
): Promise<void> {
  const unknown = job.uncertain_since?.getTime() ?? null;
  let outcome: MailOutcome = { kind: 'unsent' };
  if (
    allowed &&
    sender.verified &&
    !sender.mock &&
    senderFresh(sender) &&
    sender.subdomain === 'send.agencyastro.com' &&
    Date.now() + 1000 < deadline
  ) {
    const payload = await payloadOrHold(tx, job, business, settings);
    if (payload === undefined) return;
    // Refresh the domain's own asked evidence before handoff. A renewal sees this latest attempt.
    await recordMailObservation(tx, job, { state: 'asked', evidence: 'mail_dispatch' });
    const sendDeadline = Math.min(
      deadline,
      job.expires_at.getTime(),
      unknown === null ? Infinity : unknown + MAIL_UNCERTAIN_MS,
    );
    if (
      Date.now() + 1000 < sendDeadline &&
      senderFresh(sender) &&
      (await mailAuthorityNow(tx, job))
    ) {
      outcome = await settings.provider.send(payload, job.id, sendDeadline);
    }
  }
  const decision =
    job.kind === 'owner_test' && outcome.kind === 'uncertain'
      ? { state: 'held' as const }
      : decideMailRetry({
          now: Date.now(),
          attempt: job.attempts,
          expiresAt: job.expires_at.getTime(),
          firstPossibleAt: job.first_possible_at?.getTime() ?? Date.now(),
          uncertainSince: unknown,
          outcome,
        });
  await settle(tx, job, decision);
}

/** The only cloud send boundary: authority locks, final gate, identical bytes, and atomic evidence. */
export async function dispatchMailJob(
  database: Database,
  business: BusinessId,
  lease: MailPassLease,
  job: MailJob,
  settings: MailDispatchSettings,
  sender: SenderReport,
  deadline: number,
): Promise<void> {
  await database.withBusiness(
    business,
    async (tx) => {
      const standing = await holdMailAuthority(tx, job);
      await tx.query('select singleton from ops.mail_control where singleton for share');
      const [current] = await tx.query<MailJob>(
        `select * from ops.mail_jobs where business_id = $1 and id = $2 and generation = $3
        and state = 'dispatching' for update`,
        [business, job.id, job.generation],
      );
      if (current === undefined) return;
      const [gate] = await tx.query<{ allowed: boolean }>(
        `select lease_id = $1 and lease_until > clock_timestamp() and
        (case when mode = 'owner_test' then $2 = 'owner_test' and owner_test_job = $3
           and owner_test_address_digest = $4
         when mode = 'live' then $2 <> 'owner_test' and $5 = any(release_classes)
         else false end) as allowed from ops.mail_control where singleton`,
        [lease.id, job.kind, job.id, mailAddressDigest(settings.ownerTestTo), job.recipient_class],
      );
      const now = Date.now();
      const unknown = job.uncertain_since?.getTime() ?? null;
      if (
        !standing ||
        !(await mailAuthorityNow(tx, job)) ||
        job.expires_at.getTime() <= now ||
        (unknown !== null && unknown + MAIL_UNCERTAIN_MS <= now)
      ) {
        await settle(tx, job, { state: unknown === null ? 'cancelled' : 'held' });
        return;
      }
      await deliverHeld(tx, business, job, settings, sender, deadline, gate?.allowed === true);
    },
    { deadline: Math.min(deadline + 2000, Date.now() + 14_000) },
  );
}
