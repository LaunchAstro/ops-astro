// SPDX-License-Identifier: AGPL-3.0-only
/* eslint-disable no-await-in-loop -- a wait polls the database in turn until the lock shows */
//
// The client-login race cases' tools: a lock held from a connection of its
// own, the database's waiters counted to see an act blocked, acts and the
// enrolment route each on a connection of their own, and every act bounded so
// a deadlock or a hang fails rather than waits.

import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { Hono } from 'hono';
import { mountEnrolment } from '../../apps/api/enrolment.ts';
import { executeCommand } from '../../packages/core-commands/src/commands/envelope.ts';
import type { CommandResult } from '../../packages/core-commands/src/commands/register-store.ts';
import { connect, type Database } from '../../packages/core-records/src/index.ts';
import type { Member } from '../commands/fixture.ts';
import { w, type Placed } from './c39-c-world.ts';
import { latch, one } from './enrolment-accept-world.ts';

const BOUND = 20_000;

export async function within<T>(work: Promise<T>, what: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const hung = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(
      () => reject(new Error(`HUNG: ${what} did not end in ${String(BOUND)} ms`)),
      BOUND,
    );
  });
  try {
    return await Promise.race([work, hung]);
  } finally {
    clearTimeout(timer);
  }
}

/** Backends of this database waiting on a lock: advisory, or a row's. */
export async function waiters(kind: 'advisory' | 'row'): Promise<number> {
  const [row] = await w.db.admin.execute<{ n: number }>(
    `select count(distinct l.pid)::int as n
       from pg_locks l join pg_stat_activity a on a.pid = l.pid
      where not l.granted and a.datname = current_database()
        and case when $1::text = 'advisory' then l.locktype = 'advisory'
                 else l.locktype in ('transactionid', 'tuple') end`,
    [kind],
  );
  return row?.n ?? 0;
}

export async function until(kind: 'advisory' | 'row', n: number, step: string): Promise<void> {
  for (let tries = 0; tries < 400; tries += 1) {
    if ((await waiters(kind)) >= n) return;
    await delay(25);
  }
  throw new Error(`NEVER_WAITED: ${step} (wanted ${String(n)} on ${kind})`);
}

export interface Held {
  release(): Promise<void>;
}

/** One statement's locks held in `business` on a connection of its own, until released. */
export async function holding(business: string, sql: string, values: unknown[]): Promise<Held> {
  const db = connect(w.db.appUrl);
  const [gate, ready] = [latch(), latch()];
  const done = db.withBusiness(business, async (tx) => {
    await tx.query(sql, values);
    ready.open();
    await gate.opened;
  });
  await Promise.race([ready.opened, done]);
  return {
    release: async () => {
      gate.open();
      try {
        await done;
      } finally {
        await db.close();
      }
    },
  };
}

export const clientRow = async (at: Placed): Promise<Held> =>
  await holding(
    at.business,
    'select id from clients where business_id = $1 and id = $2 for update',
    [at.business, at.clientId],
  );

export const addressKey = async (business: string, address: string): Promise<Held> =>
  await holding(business, 'select pg_advisory_xact_lock(hashtextextended($1, 0))', [
    `login-address:${address}`,
  ]);

/** A command as a person, on its own connection. */
export async function act(
  database: Database,
  business: string,
  who: Member,
  command: string,
  body: Readonly<Record<string, unknown>>,
): Promise<CommandResult> {
  return await executeCommand(database, business, who.presented, 'api', {
    command,
    operationId: randomUUID(),
    ...body,
  } as never);
}

/** The enrolment route on its own connection: the status it answers. */
export async function enrolOn(database: Database, token: string): Promise<number> {
  const server = new Hono();
  mountEnrolment(server, database);
  const answer = await server.fetch(
    new Request('http://api.test/api/enrol', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ token }),
    }),
  );
  return answer.status;
}

/** Two connections of their own for the two acts, closed after. */
export async function twoConnections<T>(
  work: (a: Database, b: Database) => Promise<T>,
): Promise<T> {
  const [a, b] = [connect(w.db.appUrl), connect(w.db.appUrl)];
  try {
    return await work(a, b);
  } finally {
    await Promise.all([a.close(), b.close()]);
  }
}

/** The client's live logins and invitations, and the logins its contacts hold. */
export async function liveAt(clientId: string): Promise<{ live: number; logins: number }> {
  return await one(
    `select (select count(*)::int from invitations where client_id = $1
                and (state = 'pending' or (state = 'accepted' and login_ended_at is null))) as live,
            (select count(*)::int from login_provisions p
               join invitations i on i.business_id = p.business_id and i.id = p.invitation_id
              where i.client_id = $1) as logins`,
    [clientId],
  );
}
