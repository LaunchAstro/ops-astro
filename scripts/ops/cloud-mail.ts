// SPDX-License-Identifier: AGPL-3.0-only
// Run inside the authorised vault wrapper. Values are environment-only; output is counts/status.
import { once } from 'node:events';
import { createInterface } from 'node:readline/promises';
import {
  connectAsAdmin,
  type AdminConnection,
} from '../../packages/core-records/src/tenancy/database.ts';
import { cloudMailSettings } from '../../apps/mail/cloud-settings.ts';
import { mailCipher } from '../../packages/core-custody/src/mail-payload.ts';
import {
  parseCredentialKeys,
  withCredentialKeys,
} from '../../packages/core-records/src/authority/credential-keys.ts';
import { provisionCloudMail, enableMailScheduling } from './cloud-mail-provision.ts';
import { cloudMailStatus } from './cloud-mail-status.ts';
import {
  installMailSchedule,
  mailSwitch,
  prepareOwnerMailTest,
  runMailPause,
  switchSaid,
} from './cloud-mail-control.ts';
import type { ReleaseOrder } from './cloud-mail-look.ts';
import { refused, releaseClass, releaseOrder, runMailRelease } from './cloud-mail-release.ts';
import { requireOperatingOperator } from './operator.ts';
import { productionAddressRefusal, type Refusal } from './staging-reset.ts';

type Environment = Readonly<Record<string, string | undefined>>;
type Say = (line: string) => void;

const required = (name: string): string => {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set.`);
  return value;
};

const operatorConnection = (address: string): AdminConnection =>
  connectAsAdmin(address, { source: 'operator', max: 1, idleSeconds: 1 });

/** The deployment's audit keys; a release needs them, and a pause goes on without. */
const auditKeys = (env: Environment): ReturnType<typeof parseCredentialKeys> =>
  parseCredentialKeys(env['DELEGATION_CREDENTIAL_KEY_ID'], env['DELEGATION_CREDENTIAL_KEYS']);

const originOf = (env: Environment): string =>
  `https://${env['PRODUCTION_PROJECT_REF'] ?? ''}.supabase.co`;

function addressFaults(env: Environment, name: string): readonly string[] {
  if ((env[name] ?? '') === '') return [`${name} is not set`];
  const modes = URL.parse(env[name] ?? '')?.searchParams.getAll('sslmode') ?? [];
  const other = productionAddressRefusal(env, name);
  const found = other === undefined ? [] : [other];
  if (modes.join() !== 'require') found.push(`${name} does not require TLS`);
  return found;
}

/** Every setting that is missing or of another installation, by name and never by value. */
export function releaseSettings(env: Environment, apply: boolean): readonly string[] {
  const unset = (names: readonly string[]): readonly string[] =>
    names.filter((name) => (env[name] ?? '') === '').map((name) => `${name} is not set`);
  const found = [
    ...unset(['PRODUCTION_PROJECT_REF', 'STAGING_PROJECT_REF']),
    ...addressFaults(env, 'DATABASE_ADMIN_URL'),
  ];
  if (apply) {
    found.push(
      ...addressFaults(env, 'DATABASE_URL'),
      ...unset(['OPS_ASTRO_TOKEN', 'OPS_ASTRO_BUSINESS', 'OPS_ASTRO_DEPLOYMENTS']),
    );
    if (env['GOTRUE_URL'] !== `${originOf(env)}/auth/v1`)
      found.push("GOTRUE_URL is not production's sign-in address");
    if (!auditKeys(env).ok)
      found.push('the audit key settings DELEGATION_CREDENTIAL_* are missing or unreadable');
  }
  return [...new Set(found)];
}

/** The words typed at this terminal; without one, or with it closed, nothing is answered. */
async function askHere(question: string): Promise<string | undefined> {
  if (!process.stdin.isTTY || !process.stdout.isTTY) return undefined;
  const lines = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const closed: Promise<undefined> = once(lines, 'close').then(() => void 0);
    return await Promise.race([lines.question(question), closed]);
  } finally {
    lines.close();
  }
}

/** A fault, a database's by its code alone, and the switch as it reads: the commit may have landed. */
async function sayFault(admin: AdminConnection, error: unknown, say: Say): Promise<void> {
  const code = (error as { code?: unknown }).code;
  const named = typeof code === 'string' && /^[0-9A-Z]{5}$/u.test(code) ? ` (${code})` : '';
  say(`cloud-mail: the run stopped${named}.`);
  try {
    say(`cloud-mail: the switch now reads: ${switchSaid(await mailSwitch(admin.execute))}.`);
  } catch {
    say('cloud-mail: the switch could not be read back. Run status, and pause if in doubt.');
  }
}

/** The release: its settings first, all of them, then one connection for the run. */
export async function releaseCommand(
  env: Environment,
  args: readonly string[],
  say: Say,
): Promise<0 | 1> {
  let order: ReleaseOrder;
  try {
    order = releaseOrder(args);
  } catch (error) {
    return refused(say, [(error as Refusal).message]);
  }
  const wrong = releaseSettings(env, order.apply);
  if (wrong.length > 0) return refused(say, wrong);
  const admin = operatorConnection(env['DATABASE_ADMIN_URL'] ?? '');
  const gate = async () => await requireOperatingOperator(env);
  const seams = { origin: originOf(env), gate, ask: askHere, request: fetch, say };
  try {
    return await withCredentialKeys(
      auditKeys(env),
      async () => await runMailRelease(admin, order, seams),
    );
  } catch (error) {
    await sayFault(admin, error, say);
    return 1;
  } finally {
    await admin.close();
  }
}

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

/** Everything, or the one class named. It asks for no sign-in: a stop is never held up. */
async function pause(admin: AdminConnection, named: readonly string[], say: Say): Promise<0 | 1> {
  const only = releaseClass(named);
  if (named.length > 0 && only === undefined) {
    say('cloud-mail: REFUSED: pause everything, or name one class: pause [staff|client].');
    return 1;
  }
  try {
    return await withCredentialKeys(
      auditKeys(process.env),
      async () => await runMailPause(admin, only, say),
    );
  } catch (error) {
    await sayFault(admin, error, say);
    return 1;
  }
}

async function act(
  admin: AdminConnection,
  action: string,
  rest: readonly string[],
): Promise<0 | 1> {
  if (action === 'status') {
    console.log(JSON.stringify(await cloudMailStatus(admin)));
    return 0;
  }
  if (action === 'pause') return await pause(admin, rest, (line) => console.log(line));
  const actions: Record<string, () => Promise<unknown>> = {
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
  return 0;
}

async function main(): Promise<0 | 1> {
  const [action = '', ...rest] = process.argv.slice(2);
  if (action === 'release')
    return await releaseCommand(process.env, rest, (line) => console.log(line));
  const address = required('DATABASE_ADMIN_URL');
  if (new URL(address).searchParams.get('sslmode') !== 'require')
    throw new Error('The operator database connection must require TLS.');
  const admin = operatorConnection(address);
  try {
    return await act(admin, action, rest);
  } finally {
    await admin.close();
  }
}

if (import.meta.main) {
  try {
    process.exitCode = await main();
  } catch {
    console.error(
      'Cloud mail operator action failed. Values withheld; inspect the named action and account status.',
    );
    process.exitCode = 1;
  }
}
