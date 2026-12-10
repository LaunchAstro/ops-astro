// SPDX-License-Identifier: AGPL-3.0-only
/* eslint-disable no-await-in-loop -- a wait polls the database in turn until the pause shows */
//
// Proof that a forced schedule paused where it says, read from the database
// as the cases run: which backend holds a lock, which backend waits, in which
// statement, and on whom. A count of waiters alone cannot tell a wait on the
// client's row from a wait on the person's row; these name the participants.

import { setTimeout as delay } from 'node:timers/promises';
import { Hono } from 'hono';
import { mountEnrolment } from '../../apps/api/enrolment.ts';
import { connect, type Database } from '../../packages/core-records/src/index.ts';
import { w } from './c39-c-world.ts';
import { latch } from './enrolment-accept-world.ts';

/** One backend of this database. */
export interface Backend {
  readonly pid: number;
}

/** Poll `look` until it answers, or fail naming the step. */
async function polled<T>(look: () => Promise<T | undefined>, step: string): Promise<T> {
  for (let tries = 0; tries < 400; tries += 1) {
    const seen = await look();
    if (seen !== undefined) return seen;
    await delay(25);
  }
  throw new Error(`NEVER_PAUSED: ${step}`);
}

/** The one backend idle in its transaction whose last statement was exactly `sql`: a holder. */
export async function holderRunning(sql: string, step: string): Promise<Backend> {
  return await polled(async () => {
    const rows = await w.db.admin.execute<{ pid: number }>(
      `select pid from pg_stat_activity
        where datname = current_database() and state = 'idle in transaction' and query = $1`,
      [sql],
    );
    return rows.length === 1 && rows[0] !== undefined ? { pid: rows[0].pid } : undefined;
  }, step);
}

/**
 * The one backend waiting on a lock that `blocker` holds, of the kind named (`advisory`, or a
 * row's: `transactionid` or `tuple`), and, when `statement` is given, in a statement containing
 * it. Fails unless exactly one backend waits so.
 */
export async function waitingOn(
  blocker: Backend,
  kind: 'advisory' | 'row',
  step: string,
  statement?: string,
): Promise<Backend> {
  return await polled(async () => {
    const rows = await w.db.admin.execute<{ pid: number }>(
      `select distinct a.pid from pg_stat_activity a join pg_locks l on l.pid = a.pid
        where a.datname = current_database() and not l.granted
          and $1::int = any (pg_blocking_pids(a.pid))
          and case when $2::text = 'advisory' then l.locktype = 'advisory'
                   else l.locktype in ('transactionid', 'tuple') end
          and ($3::text is null or position($3::text in a.query) > 0)`,
      [blocker.pid, kind, statement ?? null],
    );
    return rows.length === 1 && rows[0] !== undefined ? { pid: rows[0].pid } : undefined;
  }, step);
}

/**
 * The backend whose open transaction holds the row against a share lock, or undefined when none
 * does: a probe on a connection of its own asks for the row `for share`, the database names who
 * it waits on, and the probe is cancelled and gone before this answers. A row locked by more
 * than one statement of one transaction has no single locker to read off the row itself.
 */
export async function rowHolder(
  table: 'clients' | 'people',
  id: string,
  business: string = w.alpha,
): Promise<number | undefined> {
  const [{ n } = { n: 0 }] = await w.db.admin.execute<{ n: number }>(
    `select count(*)::int as n from public.${table} where id = $1`,
    [id],
  );
  if (n !== 1) throw new Error(`no ${table} row ${id} to read a holder of`);
  const probe = connect(w.db.appUrl);
  const pid = latch();
  let probePid = 0;
  const asked = probe
    .withBusiness(business, async (tx) => {
      const [me] = await tx.query<{ pid: number }>('select pg_backend_pid() as pid');
      probePid = me?.pid ?? 0;
      pid.open();
      await tx.query(`set local lock_timeout = '5s'`);
      await tx.query(`select id from public.${table} where id = $1 for share`, [id]);
      return 'free' as const;
    })
    .catch(() => 'cancelled' as const);
  try {
    await pid.opened;
    for (let tries = 0; tries < 200; tries += 1) {
      const [row] = await w.db.admin.execute<{ by: number[] }>(
        'select pg_blocking_pids($1) as by',
        [probePid],
      );
      const by = row?.by ?? [];
      if (by.length > 0) {
        await w.db.admin.execute('select pg_cancel_backend($1)', [probePid]);
        if ((await asked) !== 'cancelled') throw new Error('the probe ended uncancelled');
        if (by.length !== 1) throw new Error(`more than one holder of ${table} ${id}`);
        return by[0];
      }
      const done = await Promise.race([asked, delay(25).then(() => 'waiting' as const)]);
      if (done === 'free') return undefined;
      if (done === 'cancelled') throw new Error(`the probe of ${table} ${id} failed`);
    }
    throw new Error(`the probe of ${table} ${id} neither waited nor ended`);
  } finally {
    await probe.close();
  }
}

/** Whether `backend` holds the lock on `address` that every invitation writer takes first. */
export async function holdsAddress(backend: Backend, address: string): Promise<boolean> {
  const [row] = await w.db.admin.execute<{ held: boolean }>(
    `select exists (
       select 1 from pg_locks l,
              (select hashtextextended('login-address:' || lower(btrim($2::text)), 0) as k) h
        where l.pid = $1 and l.locktype = 'advisory' and l.granted and l.objsubid = 1
          and l.classid::bigint = ((h.k >> 32) & 4294967295)
          and l.objid::bigint = (h.k & 4294967295)) as held`,
    [backend.pid, address],
  );
  return row?.held === true;
}

/** The enrolment route on its own connection: its status and its body. */
export async function enrolAnswered(
  database: Database,
  token: string,
): Promise<{ readonly status: number; readonly body: unknown }> {
  const server = new Hono();
  mountEnrolment(server, database);
  const answer = await server.fetch(
    new Request('http://api.test/api/enrol', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ token }),
    }),
  );
  return { status: answer.status, body: await answer.json() };
}
