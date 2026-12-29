// SPDX-License-Identifier: AGPL-3.0-only
//
// What the release cases share (#3890): an installation whose hosted mail is set up and tested
// but off. Postgres here has neither of Supabase's scheduler extensions, so the scheduler's table,
// its one function and the network call are stand-ins of the same names. The mail login is the
// cluster's, so the test's own restricted login stands in for it in the one statement that asks.

import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AdminConnection } from '../../packages/core-records/src/index.ts';
import type { ReleaseOrder } from '../../scripts/ops/cloud-mail-look.ts';
import {
  phraseFor,
  runMailRelease,
  type ReleaseSeams,
} from '../../scripts/ops/cloud-mail-release.ts';
import type { ReleaseClass } from '../../scripts/ops/cloud-mail-waiting.ts';
import type { Gate } from '../../scripts/ops/operator.ts';

export const ORIGIN = 'https://made-up.example.test';

/** The set-up of docs/local/CLOUD-MAIL.md, done: schedule running, worker there, test delivered. */
export async function plantMailParts(
  admin: AdminConnection,
  at: { readonly business: string; readonly worker: string },
): Promise<string> {
  await admin.execute(`
    create schema if not exists cron;
    create schema if not exists net;
    create table if not exists cron.job (jobid bigint primary key, jobname text, active boolean, command text);
    create or replace function cron.alter_job(job_id bigint, active boolean) returns void
      language sql as $f$ update cron.job set active = $2 where jobid = $1 $f$;
    create or replace function net.http_post(url text) returns bigint language sql as 'select 1::bigint';
    delete from cron.job`);
  await admin.execute(`insert into cron.job values (1, 'ops-mail-every-minute', true, $1::text)`, [
    `select net.http_post(url := '${ORIGIN}/functions/v1/ops-mail/tick')`,
  ]);
  const [test] = await admin.execute<{ id: string }>(
    `insert into ops.mail_jobs (business_id, id, kind, worker_actor_id, recipient_class,
       address_digest, payload_digest, state, expires_at)
     values ($1, gen_random_uuid(), 'owner_test', $2, 'owner_test', $3, $3, 'delivered', now())
     returning id`,
    [at.business, at.worker, randomBytes(32).toString('hex')],
  );
  if (test === undefined) throw new Error('No owner test.');
  await admin.execute(
    `update ops.mail_control set mode = 'off', release_classes = '{}', owner_test_job = $1,
            release_evidence = 'made-up owner approval', lease_id = null, lease_until = null,
            daily_limit = 20, day_reserved = 0 where singleton`,
    [test.id],
  );
  return test.id;
}

/** `admin`, asking after `login` where the tool asks after the cluster's mail login. */
export function withMailLogin(admin: AdminConnection, login: string): AdminConnection {
  const asked = (text: string): string =>
    text.replace("to_regrole('ops_astro_mail_login')", `to_regrole('"${login}"')`);
  return {
    ...admin,
    execute: async (text, parameters) => await admin.execute(asked(text), parameters),
    transaction: async (body, options) =>
      await admin.transaction(
        async (query) =>
          await body(async (text, parameters) => await query(asked(text), parameters)),
        options,
      ),
  };
}

/** A gate that admits one person, as `requireOperatingOperator` answers one. */
export const gateFor = (personId: string, businessId: string): Gate => ({
  ok: true,
  operator: { personId, business: 'alpha', businessId },
  records: '',
  recordSignIn: async () => await Promise.resolve(),
  recordTestedRestore: async () => await Promise.resolve(''),
  stillOperator: async () => await Promise.resolve(),
  holdingGrant: async (during) => await during(() => {}),
});

export interface Released {
  readonly status: 0 | 1;
  readonly printed: string;
  readonly asked: number;
}

/** One run of the command past its settings, typing the right words unless told otherwise. */
export async function releaseAs(
  admin: AdminConnection,
  gate: Gate,
  order: Partial<ReleaseOrder> & { readonly only: ReleaseClass },
  seams: Partial<ReleaseSeams> = {},
): Promise<Released> {
  const whole = { sendWaiting: false, apply: true, ...order };
  const records = mkdtempSync(join(tmpdir(), 'mail-release-'));
  const lines: string[] = [];
  let asked = 0;
  try {
    const status = await runMailRelease(admin, whole, {
      origin: ORIGIN,
      gate: async () => await Promise.resolve(gate.ok ? { ...gate, records } : gate),
      request: async () => await Promise.resolve(new Response(null, { status: 401 })),
      say: (line) => lines.push(line),
      ...seams,
      ask: async (question) => {
        asked += 1;
        return await (seams.ask?.(question) ?? Promise.resolve(phraseFor(whole)));
      },
    });
    return { status, printed: lines.join('\n'), asked };
  } finally {
    rmSync(records, { recursive: true, force: true });
  }
}
