// SPDX-License-Identifier: AGPL-3.0-only
// Run inside the authorised vault wrapper. Values are environment-only; output is counts/status.
import {
  connectAsAdmin,
  type AdminConnection,
} from '../../packages/core-records/src/tenancy/database.ts';
import { cloudMailSettings } from '../../apps/mail/cloud-settings.ts';
import { mailCipher } from '../../packages/core-custody/src/mail-payload.ts';
import { provisionCloudMail, enableMailScheduling } from './cloud-mail-provision.ts';
import { cloudMailStatus } from './cloud-mail-status.ts';
import { installMailSchedule, pauseCloudMail, prepareOwnerMailTest } from './cloud-mail-control.ts';

const required = (name: string): string => {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set.`);
  return value;
};

async function ownerTest(admin: AdminConnection): Promise<void> {
  const settings = cloudMailSettings(process.env);
  await prepareOwnerMailTest(admin, {
    businessId: required('MAIL_TEST_BUSINESS_ID'),
    workerActorId: required('MAIL_TEST_WORKER_ID'),
    address: settings.ownerTestTo,
    identity: settings,
    cipher: mailCipher(settings.payloadKey),
    authorisation: required('MAIL_OWNER_TEST_AUTHORISATION'),
  });
}

async function act(admin: AdminConnection, action: string): Promise<void> {
  if (action === 'status') {
    console.log(JSON.stringify(await cloudMailStatus(admin)));
    return;
  }
  const actions: Record<string, () => Promise<unknown>> = {
    pause: async () => await pauseCloudMail(admin),
    provision: async () =>
      await provisionCloudMail(
        admin,
        required('MAIL_TEST_BUSINESS_ID'),
        required('MAIL_DATABASE_PASSWORD'),
      ),
    extensions: async () => await enableMailScheduling(admin),
    schedule: async () =>
      await installMailSchedule(admin, required('SUPABASE_URL'), required('MAIL_TRIGGER_SECRET')),
    'enable-schedule': async () =>
      await admin.execute(
        "select cron.alter_job(jobid, active := true) from cron.job where jobname = 'ops-mail-every-minute'",
      ),
    'owner-test': async () => await ownerTest(admin),
  };
  const run = actions[action];
  if (run === undefined) throw new Error('Unknown mail operator action.');
  await run();
  console.log(`Mail action ${action} completed. No general mail released.`);
}

async function main(): Promise<void> {
  const address = required('DATABASE_ADMIN_URL');
  if (new URL(address).searchParams.get('sslmode') !== 'require')
    throw new Error('The operator database connection must require TLS.');
  const admin = connectAsAdmin(address, { source: 'operator', max: 1, idleSeconds: 1 });
  try {
    await act(admin, process.argv[2] ?? '');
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
