// SPDX-License-Identifier: AGPL-3.0-only
// Run inside the authorised vault wrapper. Values are environment-only; output is counts/status.
import { connectAsAdmin } from '../../packages/core-records/src/tenancy/database.ts';
import { cloudMailSettings } from '../../apps/mail/cloud-settings.ts';
import { mailCipher } from '../../packages/core-custody/src/mail-payload.ts';
import { installMailSchedule, pauseCloudMail, prepareOwnerMailTest } from './cloud-mail-control.ts';

const required = (name: string): string => {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set.`);
  return value;
};

async function main(): Promise<void> {
  const action = process.argv[2];
  if (!['status', 'pause', 'schedule', 'enable-schedule', 'owner-test'].includes(action ?? '')) {
    throw new Error('Choose status, pause, schedule, enable-schedule or owner-test.');
  }
  const admin = connectAsAdmin(required('DATABASE_ADMIN_URL'), {
    source: 'operator',
    max: 1,
    idleSeconds: 1,
  });
  try {
    if (action === 'status') {
      const control = await admin.execute(
        'select mode, owner_test_job is not null as test_reserved, lease_until > clock_timestamp() as in_flight, day_reserved, daily_limit from ops.mail_control',
      );
      const queues = await admin.execute(`select kind, state, count(*)::int as messages,
        floor(extract(epoch from clock_timestamp() - min(created_at)) / 60)::int as oldest_minutes,
        count(*) filter (where needs_attention)::int as needs_attention
        from ops.mail_jobs group by kind, state order by kind, state`);
      console.log(JSON.stringify({ control, queues }));
    } else if (action === 'pause') {
      await pauseCloudMail(admin);
      console.log('Mail admission and its schedule are off.');
    } else if (action === 'schedule') {
      await installMailSchedule(admin, required('SUPABASE_URL'), required('MAIL_TRIGGER_SECRET'));
      console.log('Minute schedule installed inactive. Mail remains off.');
    } else if (action === 'enable-schedule') {
      await admin.execute(
        "select cron.alter_job(jobid, active := true) from cron.job where jobname = 'ops-mail-every-minute'",
      );
      console.log('Minute schedule active. Mail mode unchanged.');
    } else {
      const settings = cloudMailSettings(process.env);
      await prepareOwnerMailTest(admin, {
        businessId: required('MAIL_TEST_BUSINESS_ID'),
        workerActorId: required('MAIL_TEST_WORKER_ID'),
        address: settings.ownerTestTo,
        identity: settings,
        cipher: mailCipher(settings.payloadKey),
        authorisation: required('MAIL_OWNER_TEST_AUTHORISATION'),
      });
      console.log('One owner test reserved. No general mail released.');
    }
  } finally {
    await admin.close();
  }
}

if (import.meta.main) {
  try {
    await main();
  } catch {
    console.error(
      'Cloud mail operator action failed. Values withheld; inspect the named action and account status.',
    );
    process.exitCode = 1;
  }
}
