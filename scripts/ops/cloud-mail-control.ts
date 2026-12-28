// SPDX-License-Identifier: AGPL-3.0-only
// Operator actions, never imported by the Edge runtime. The release is cloud-mail-release.ts.
import { randomUUID } from 'node:crypto';
import { writeAuditEvent } from '../../packages/core-commands/src/commands/audit.ts';
import { payloadDigest } from '../../packages/core-digest/src/index.ts';
import type { AdminConnection } from '../../packages/core-records/src/tenancy/database.ts';
import {
  mailAddressDigest,
  type MailIdentity,
} from '../../packages/core-custody/src/mail-outbox.ts';
import type { MailCipher } from '../../packages/core-custody/src/mail-payload.ts';
import type { ReleaseClass } from './cloud-mail-waiting.ts';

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

/** The release switch as the database holds it. The evidence is compared, never printed. */
export interface MailSwitch {
  readonly mode: string;
  readonly classes: readonly string[];
  readonly evidence: string | null;
}

export async function mailSwitch(query: AdminConnection['execute']): Promise<MailSwitch> {
  const [held] = await query<MailSwitch>(
    `select mode, release_classes as classes, release_evidence as evidence
       from ops.mail_control where singleton`,
  );
  if (held === undefined) throw new Error('The mail switch has no row.');
  return held;
}

export const switchSaid = ({ mode, classes }: Pick<MailSwitch, 'mode' | 'classes'>): string =>
  mode === 'live' ? `live for ${classes.join(' and ')}` : mode === 'off' ? 'off' : 'the owner test';

export interface MailPause {
  /** The classes this pause stopped: none when they were off already. */
  readonly stopped: readonly string[];
  readonly after: Pick<MailSwitch, 'mode' | 'classes'>;
  readonly passRunning: boolean;
  /** Messages of the stopped classes that may already be with the provider. */
  readonly handedOver: number;
  /** False when only the switch could be closed: no audit event, and the schedule as it was. */
  readonly whole: boolean;
}

/**
 * Pause one class, or everything. The switch, its audit event and the schedule go together; when
 * any of the other two fails, the switch alone is closed, since a stop never waits on its record.
 */
export async function pauseCloudMail(
  admin: AdminConnection,
  only?: ReleaseClass,
): Promise<MailPause> {
  try {
    return await stopMail(admin, only, true);
  } catch {
    return await stopMail(admin, only, false);
  }
}

/** Closes admission first; a send in flight holds the row, so it finishes while the lock is awaited. */
async function stopMail(
  admin: AdminConnection,
  only: ReleaseClass | undefined,
  whole: boolean,
): Promise<MailPause> {
  return await admin.transaction(
    async (query) => {
      await query('select singleton from ops.mail_control where singleton for update');
      const { mode, classes } = await mailSwitch(query);
      const live = mode === 'live' ? classes : [];
      const stopped = live.filter((one) => only === undefined || one === only);
      const left = live.filter((one) => !stopped.includes(one));
      const after =
        left.length > 0
          ? { mode, classes: left }
          : only === undefined || mode === 'live'
            ? { mode: 'off', classes: [] }
            : { mode, classes };
      await query('update ops.mail_control set mode = $1, release_classes = $2 where singleton', [
        after.mode,
        after.classes,
      ]);
      if (whole) {
        if (after.mode === 'off') await stopSchedule(query);
        await recordPause(query, stopped);
      }
      const [flight] = await query<{ running: boolean; handed: number }>(
        `select coalesce(lease_until > clock_timestamp(), false) as running,
                (select count(*)::int from ops.mail_jobs where recipient_class = any($1::text[])
                    and (state = 'dispatching' or (state = 'pending' and uncertain_since is not null)))
                  as handed from ops.mail_control where singleton`,
        [stopped],
      );
      return {
        stopped,
        after,
        passRunning: flight?.running === true,
        handedOver: flight?.handed ?? 0,
        whole,
      };
    },
    { deadline: Date.now() + 15_000 },
  );
}

async function stopSchedule(query: AdminConnection['execute']): Promise<void> {
  const [installed] = await query<{ present: boolean }>(
    "select to_regclass('cron.job') is not null as present",
  );
  if (installed?.present === true) {
    await query(
      "select cron.alter_job(jobid, active := false) from cron.job where jobname = 'ops-mail-every-minute'",
    );
  }
}

/**
 * One audit event for each class stopped, in the business the owner test ran in, as its mail
 * worker: a pause asks for no sign-in, so that an ended one can never hold a stop up.
 */
async function recordPause(
  query: AdminConnection['execute'],
  stopped: readonly string[],
): Promise<void> {
  if (stopped.length === 0) return;
  const [worker] = await query<{ business: string; actor: string }>(
    `select j.business_id as business, j.worker_actor_id as actor from ops.mail_jobs j
       join ops.mail_control c on c.owner_test_job = j.id where c.singleton`,
  );
  if (worker === undefined) throw new Error('No mail worker to record the pause as.');
  await query("select set_config('app.business_id', $1, true)", [worker.business]);
  for (const one of stopped) {
    // oxlint-disable-next-line no-await-in-loop -- the audit chain takes one event at a time
    await writeAuditEvent(
      { businessId: worker.business, query },
      {
        actorId: worker.actor,
        command: `mail.pause_${one}`,
        outcome: 'applied',
        payloadDigest: payloadDigest({ class: one }),
      },
    );
  }
}

/** Pause, then read the switch back: what it says is what the database holds. */
export async function runMailPause(
  admin: AdminConnection,
  only: ReleaseClass | undefined,
  say: (line: string) => void,
): Promise<0 | 1> {
  const { stopped, after, passRunning, handedOver, whole } = await pauseCloudMail(admin, only);
  const now = await mailSwitch(admin.execute);
  const same = now.mode === after.mode && now.classes.join() === after.classes.join();
  say(
    `cloud-mail: ${stopped.length === 0 ? 'no class was released' : `stopped ${stopped.join(' and ')}`}. ` +
      `The switch now reads: ${switchSaid(now)}.`,
  );
  if (handedOver > 0)
    say(
      `cloud-mail: ${String(handedOver)} mail(s) may already be with the provider and cannot be called back.`,
    );
  if (passRunning)
    say(
      'cloud-mail: a sending pass was running. It can start no further send of what was stopped.',
    );
  if (!same) say('cloud-mail: NOT AS LEFT: somebody changed the switch since. Look again.');
  if (!whole)
    say(
      'cloud-mail: only the switch was closed: the audit event or the schedule failed. Tell the director.',
    );
  return same && whole ? 0 : 1;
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
