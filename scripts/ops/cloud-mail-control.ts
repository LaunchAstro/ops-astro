// SPDX-License-Identifier: AGPL-3.0-only
// Operator actions, never imported by the Edge runtime. No live-release command is provided.
import { randomUUID } from 'node:crypto';
import type { AdminConnection } from '../../packages/core-records/src/tenancy/database.ts';
import {
  mailAddressDigest,
  type MailIdentity,
} from '../../packages/core-custody/src/mail-outbox.ts';
import type { MailCipher } from '../../packages/core-custody/src/mail-payload.ts';

export interface OwnerMailTest {
  readonly businessId: string;
  readonly workerActorId: string;
  readonly address: string;
  readonly identity: MailIdentity;
  readonly cipher: MailCipher;
  readonly authorisation: string;
}

function ownerTestPayload(test: OwnerMailTest, id: string): ReturnType<MailCipher['seal']> {
  const payload = JSON.stringify({
    from: `Ops Astro <${test.identity.from}>`,
    to: [test.address],
    reply_to: test.identity.replyTo,
    subject: 'Ops Astro email delivery test',
    text: `This is the authorised owner-only test of Ops Astro mail from Supabase.\n\nOpen Ops Astro: ${test.identity.appOrigin}\n\nTeam and client invitations remain off.\n\nOps Astro · Agency Astro`,
  });
  return test.cipher.seal({ businessId: test.businessId, jobId: id }, payload);
}

/** A single distinct message for this installation. A retry of this operator action refuses. */
export async function prepareOwnerMailTest(
  admin: AdminConnection,
  test: OwnerMailTest,
): Promise<string> {
  if (!test.authorisation.trim()) throw new Error('Owner test authorisation is required.');
  const id = randomUUID();
  const sealed = ownerTestPayload(test, id);
  await admin.transaction(
    async (query) => {
      await query('select singleton from ops.mail_control where singleton for update');
      const [control] = await query<{ mode: string; owner_test_job: string | null }>(
        'select mode, owner_test_job from ops.mail_control where singleton',
      );
      if (control?.mode !== 'off' || control.owner_test_job !== null)
        throw new Error('The owner test is already reserved or mail is not off.');
      await query("select set_config('app.business_id', $1, true)", [test.businessId]);
      const worker = await query(
        `select id from public.actors where business_id = $1 and id = $2 and kind = 'worker' and active for share`,
        [test.businessId, test.workerActorId],
      );
      if (worker.length !== 1) throw new Error('The mail worker is unavailable.');
      await query(
        `insert into ops.mail_jobs (business_id, id, kind, worker_actor_id, recipient_class,
      address_digest, payload_digest, ciphertext, expires_at)
      values ($1, $2, 'owner_test', $3, 'owner_test', $4, $5, $6, clock_timestamp() + interval '24 hours')`,
        [
          test.businessId,
          id,
          test.workerActorId,
          mailAddressDigest(test.address),
          sealed.digest,
          sealed.ciphertext,
        ],
      );
      await query(
        `update ops.mail_control set mode = 'owner_test', owner_test_job = $1,
      owner_test_address_digest = $2, release_evidence = $3, next_pass_at = clock_timestamp()
      where singleton`,
        [id, mailAddressDigest(test.address), test.authorisation],
      );
    },
    { deadline: Date.now() + 5000 },
  );
  return id;
}

/** Pause admission first; in-flight calls finish while the row lock is awaited. */
export async function pauseCloudMail(admin: AdminConnection): Promise<void> {
  await admin.transaction(
    async (query) => {
      await query("update ops.mail_control set mode = 'off' where singleton");
      const [installed] = await query<{ present: boolean }>(
        "select to_regclass('cron.job') is not null as present",
      );
      if (installed?.present === true) {
        await query(
          "select cron.alter_job(jobid, active := false) from cron.job where jobname = 'ops-mail-every-minute'",
        );
      }
    },
    { deadline: Date.now() + 15_000 },
  );
}

/** pg_net holds only this trigger credential, never a database, Resend or Supabase admin key. */
export async function installMailSchedule(
  admin: AdminConnection,
  projectOrigin: string,
  triggerSecret: string,
): Promise<void> {
  const url = new URL(projectOrigin);
  if (
    url.protocol !== 'https:' ||
    !/^[a-z0-9]+\.supabase\.co$/u.test(url.hostname) ||
    url.href !== `${url.origin}/`
  ) {
    throw new Error('The mail scheduler needs the exact Supabase project origin.');
  }
  if (!/^[A-Za-z0-9_-]{43}$/u.test(triggerSecret))
    throw new Error('The mail trigger secret is invalid.');
  await admin.transaction(
    async (query) => {
      const [control] = await query<{ mode: string }>(
        'select mode from ops.mail_control where singleton for update',
      );
      if (control?.mode !== 'off') throw new Error('Pause mail before installing its schedule.');
      const [secret] = await query<{ id: string }>(
        "select id from vault.secrets where name = 'ops-mail-trigger'",
      );
      if (secret === undefined)
        await query("select vault.create_secret($1, 'ops-mail-trigger')", [triggerSecret]);
      else await query('select vault.update_secret($1, $2)', [secret.id, triggerSecret]);
      const command = `select net.http_post(url := '${url.origin}/functions/v1/ops-mail/tick',
      headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization',
        'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'ops-mail-trigger')),
      body := '{}'::jsonb, timeout_milliseconds := 55000);`;
      await query("select cron.schedule('ops-mail-every-minute', '* * * * *', $1)", [command]);
      await query(
        "select cron.alter_job(jobid, active := false) from cron.job where jobname = 'ops-mail-every-minute'",
      );
    },
    { deadline: Date.now() + 5000 },
  );
}
