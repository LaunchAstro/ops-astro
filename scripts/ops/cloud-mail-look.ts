// SPDX-License-Identifier: AGPL-3.0-only
//
// The look a release of hosted mail starts with (cloud-mail-release.ts): what waits for one class,
// by kind and as counts alone, the switch now and after, and every part that is missing, all in
// one answer. It writes nothing. The release reads it again under the gate's lock.
//
// Sending what waited is refused when it is more than today has room for. Every class and kind
// shares one daily limit, and the worker sends in the order things were prepared, so the rest
// would stand in front of each new invitation, whose link lasts 7 days, and each password reset,
// whose link lasts 30 minutes. They would run out in the queue.

import { GATE_LETS_SEND } from '../../packages/core-custody/src/invitation-rows.ts';
import type { AdminConnection } from '../../packages/core-records/src/index.ts';
import { switchSaid, type MailSwitch } from './cloud-mail-control.ts';
import {
  mailWaiting,
  RELEASE_CLASSES,
  type MailWaiting,
  type ReleaseClass,
} from './cloud-mail-waiting.ts';
import { Refusal } from './staging-reset.ts';

type Query = AdminConnection['execute'];

export interface ReleaseOrder {
  readonly only: ReleaseClass;
  readonly sendWaiting: boolean;
  readonly apply: boolean;
}

/** What one look found. `missing` is every part that is not there, in the order it is set up. */
export interface MailLook extends MailSwitch {
  readonly passRunning: boolean;
  readonly dailyLimit: number;
  readonly leftToday: number;
  readonly waiting: readonly MailWaiting[];
  readonly missing: readonly string[];
}

interface Parts extends Omit<MailLook, 'waiting' | 'missing'> {
  /** The one owner test's state, or null while there has been none. Read, never written. */
  readonly test: string | null;
  readonly worker: boolean;
  readonly login: boolean;
  readonly cron: boolean;
  readonly net: boolean;
  /** Whether the first-client gate lets a client's mail go: the worker's own rule, unchanged. */
  readonly clients: boolean;
  /** Whether this login reads every business's rows; one that cannot would count none waiting. */
  readonly reads: boolean;
}

const PARTS = `select c.mode, c.release_classes as classes, c.release_evidence as evidence,
    coalesce(c.lease_until > clock_timestamp(), false) as "passRunning", c.daily_limit as "dailyLimit",
    greatest(0, c.daily_limit - case when c.day_start = (clock_timestamp() at time zone 'UTC')::date
      then c.day_reserved else 0 end) as "leftToday",
    j.state as test,
    exists (select 1 from public.actors a where a.kind = 'worker' and a.active
      and (j.id is null or (a.business_id = j.business_id and a.id = j.worker_actor_id))) as worker,
    to_regrole('ops_astro_mail_login') is not null as login,
    to_regclass('cron.job') is not null as cron,
    exists (select 1 from pg_catalog.pg_proc f join pg_catalog.pg_namespace n on n.oid = f.pronamespace
      where n.nspname = 'net' and f.proname = 'http_post') as net,
    (select ${GATE_LETS_SEND} from (values ('client'::text)) i(client_id)) as clients,
    (select rolsuper or rolbypassrls from pg_catalog.pg_roles where rolname = current_user) as reads
  from ops.mail_control c left join ops.mail_jobs j on j.id = c.owner_test_job
 where c.singleton`;

/** The schedule's fault, asked only of a database that has the scheduler's table. */
async function scheduleFault(query: Query, origin: string): Promise<string | undefined> {
  const jobs = await query<{ active: boolean; ours: boolean }>(
    `select active, strpos(command, $1) > 0 as ours from cron.job
      where jobname = 'ops-mail-every-minute'`,
    [`'${origin}/functions/v1/ops-mail/tick'`],
  );
  if (jobs.length === 0) return 'the mail schedule is not installed: run schedule';
  if (!jobs.every((job) => job.ours))
    return 'the mail schedule calls another address: run schedule';
  return jobs.every((job) => job.active)
    ? undefined
    : 'the mail schedule is switched off: run enable-schedule';
}

function testFault(test: string | null): string | undefined {
  if (test === null) return 'the one test mail to the owner has not been sent: run owner-test';
  return test === 'delivered'
    ? undefined
    : `the one test mail to the owner is ${test}, not delivered: look it up at the provider, never send it again`;
}

export async function lookAtMail(
  query: Query,
  only: ReleaseClass,
  origin: string,
): Promise<MailLook> {
  const [parts] = await query<Parts>(PARTS);
  if (parts === undefined) throw new Refusal('the mail switch has no row');
  if (!parts.reads)
    throw new Refusal("DATABASE_ADMIN_URL's login cannot read every business's mail");
  const { mode, classes, evidence, passRunning, dailyLimit, leftToday } = parts;
  const missing = [
    parts.login ? undefined : "mail's own database login is not there: run provision",
    parts.worker ? undefined : 'there is no active mail worker: run provision',
    parts.cron ? undefined : 'the scheduler part pg_cron is not there: run extensions',
    parts.net ? undefined : 'the scheduler part pg_net is not there: run extensions',
    parts.cron
      ? await scheduleFault(query, origin)
      : 'the mail schedule is not installed: run schedule',
    testFault(parts.test),
    only === 'staff' || parts.clients
      ? undefined
      : 'the first-client gate still has open items, so no client mail may go',
  ].filter((fault) => fault !== undefined);
  const waiting = await mailWaiting(query, only);
  return { mode, classes, evidence, passRunning, dailyLimit, leftToday, waiting, missing };
}

/**
 * Whether the sending function is there with its settings. Asked without the trigger's secret, our
 * own answer is a bare 401: the function reads all its settings before it can answer anything, and
 * does no work for a caller it does not know.
 */
export async function functionFault(
  origin: string,
  request: typeof fetch,
): Promise<string | undefined> {
  try {
    const answer = await request(`${origin}/functions/v1/ops-mail/tick`, {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(10_000),
    });
    if (answer.status === 401 && (await answer.text()) === '') return undefined;
    return answer.status === 404
      ? 'the sending function ops-mail is not deployed'
      : 'the sending function ops-mail does not answer as ours: one of its settings may be missing';
  } catch {
    return 'the sending function ops-mail could not be reached';
  }
}

const mailsIn = (look: MailLook): number => look.waiting.reduce((sum, row) => sum + row.mails, 0);

/** Why this order may not run, beyond a missing part. */
export function faults(
  look: MailLook,
  { only, sendWaiting }: Omit<ReleaseOrder, 'apply'>,
): readonly string[] {
  const mails = mailsIn(look);
  return [
    look.mode === 'live' && look.classes.includes(only) ? `${only} is released already` : undefined,
    look.mode === 'owner_test' ? 'the test mail to the owner is still on its way' : undefined,
    sendWaiting && mails > look.leftToday
      ? `${String(mails)} mails waited and today has room for ${String(look.leftToday)}: the rest would hold up new invitations and password links until they ran out. Release without --send-waiting, then press Send again on the few that matter`
      : undefined,
  ].filter((fault) => fault !== undefined);
}

export const classesAfter = (look: MailSwitch, only: ReleaseClass): readonly string[] =>
  RELEASE_CLASSES.filter(
    (one) => one === only || (look.mode === 'live' && look.classes.includes(one)),
  );

function rowSaid({ kind, waiting, mails, stopped, oldest_minutes }: MailWaiting): string {
  const age =
    oldest_minutes === null ? '' : `, oldest ${String(Math.floor(oldest_minutes / 1440))} days`;
  return `  ${kind}: ${String(waiting)} waiting (${String(mails)} mails${age}), ${String(stopped)} run out or stopped`;
}

export function lookSaid(look: MailLook, order: ReleaseOrder): readonly string[] {
  const { only, sendWaiting } = order;
  const mails = mailsIn(look);
  const left = look.leftToday - mails;
  return [
    `cloud-mail: a look at ${only} on production. Nothing is changed by looking.`,
    `now: ${switchSaid(look)}. After: ${switchSaid({ mode: 'live', classes: classesAfter(look, only) })}.`,
    look.waiting.length === 0 ? `nothing waits for ${only}.` : `waiting for ${only}:`,
    ...look.waiting.map((one) => rowSaid(one)),
    'Run-out and stopped mail never goes, whichever way it is released.',
    sendWaiting
      ? `What waited IS SENT: up to ${String(mails)} mails.`
      : 'What waited is HELD BACK for good: a notice stays in the app, and Send again makes a fresh invitation or link. Only --send-waiting sends it.',
    `today: ${String(look.leftToday)} of ${String(look.dailyLimit)} mails left, for every class and kind together, until midnight UTC.`,
    ...(sendWaiting && mails > 0 && left >= 0
      ? [`That leaves ${String(left)} for anything new today.`]
      : []),
    ...(look.leftToday === 0 ? ['No new mail goes before then.'] : []),
  ];
}

/** What a look saw, without what moves by itself: ages, today's room and a pass's lease. */
export const seen = ({ mode, classes, evidence, missing, waiting }: MailLook): string =>
  JSON.stringify([
    mode,
    classes,
    evidence,
    missing,
    waiting.map((one) => [one.kind, one.waiting, one.mails, one.stopped]),
  ]);
