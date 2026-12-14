// SPDX-License-Identifier: AGPL-3.0-only
import { createHash } from 'node:crypto';
import type { EmailHookEvent } from '../../core-connectors/src/index.ts';
import type { BusinessId, Database } from '../../core-records/src/index.ts';
import { recordMailObservation, type MailJob } from './mail-authority.ts';

/** Retain only verified message evidence, including an event arriving before send settlement. */
export async function rememberMailEvent(
  database: Database,
  business: BusinessId,
  event: EmailHookEvent,
): Promise<void> {
  if (!['email.delivered', 'email.bounced'].includes(event.type)) return;
  await database.withBusiness(
    business,
    async (tx) => {
      await tx.query(
        `insert into ops.mail_events (event_digest, message_id, kind)
      values ($1, $2, $3) on conflict (event_digest) do nothing`,
        [createHash('sha256').update(event.id).digest('hex'), event.messageId, event.type],
      );
    },
    { deadline: Date.now() + 3000 },
  );
}

/** Bounce is terminal; delivery never restores a bounced message. No event creates mail. */
export async function reconcileMailEvents(
  database: Database,
  business: BusinessId,
  deadline: number,
): Promise<void> {
  await database.withBusiness(
    business,
    async (tx) => {
      const jobs = await tx.query<MailJob & { bounced: boolean; delivered: boolean }>(
        `select j.*, exists (select 1 from ops.mail_events e where e.message_id = j.message_id and e.kind = 'email.bounced') as bounced,
         exists (select 1 from ops.mail_events e where e.message_id = j.message_id and e.kind = 'email.delivered') as delivered
       from ops.mail_jobs j where business_id = $1 and state in ('accepted', 'delivered')
         and exists (select 1 from ops.mail_events e where e.message_id = j.message_id
           and (e.kind = 'email.bounced' or j.state = 'accepted'))
       order by j.updated_at, j.id limit 20 for update of j skip locked`,
        [business],
      );
      for (const job of jobs) {
        const state = job.bounced ? 'bounced' : 'delivered';
        // oxlint-disable-next-line no-await-in-loop -- one atomic observation per locked message
        await tx.query(
          `update ops.mail_jobs set state = $3, updated_at = clock_timestamp(), needs_attention = $4
        where business_id = $1 and id = $2`,
          [business, job.id, state, job.bounced],
        );
        // oxlint-disable-next-line no-await-in-loop -- domain evidence and queue evidence commit together
        await recordMailObservation(tx, job, {
          state: job.bounced ? 'failed' : 'delivered',
          evidence: `${state}:${job.message_id ?? ''}`,
        });
      }
      await tx.query(
        `delete from ops.mail_events where received_at < clock_timestamp() - interval '7 days'`,
      );
    },
    { deadline },
  );
}
