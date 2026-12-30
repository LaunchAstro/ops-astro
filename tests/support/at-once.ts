// SPDX-License-Identifier: AGPL-3.0-only
//
// Callers that truly meet. `connect` opens one connection unless told
// otherwise, so two calls sent through one server reach Postgres one after the
// other and a race between them passes with its lock taken out (#499). Here
// each caller brings a connection of its own, something else already holds what
// they all need, and it lets go only once the database shows every one of them
// waiting for it.

import { createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import {
  advisoryLock,
  type AdminConnection,
  type BusinessId,
} from '../../packages/core-records/src/tenancy/database.ts';
import { hold, type Held } from './lock-waits.ts';

/** Every advisory lock is asked for in these words (`advisoryLock`). */
export const ADVISORY = 'pg_advisory_xact_lock(hashtextextended';

/** Waits until `count` backends of this database wait on a lock in `statement`. */
async function standing(
  admin: Pick<AdminConnection, 'execute'>,
  statement: string,
  count: number,
): Promise<void> {
  let seen = 0;
  for (let attempt = 0; attempt < 500; attempt += 1) {
    // oxlint-disable-next-line no-await-in-loop -- polls, one look at a time
    const rows = await admin.execute<{ readonly n: number }>(
      `select count(*)::int as n from pg_stat_activity
        where datname = current_database() and pid <> pg_backend_pid()
          and wait_event_type = 'Lock' and strpos(query, $1) > 0`,
      [statement],
    );
    seen = rows[0]?.n ?? 0;
    if (seen >= count) return;
    // oxlint-disable-next-line no-await-in-loop -- polls, one look at a time
    await delay(10);
  }
  throw new Error(`${String(seen)} of ${String(count)} callers waited in "${statement}"`);
}

/**
 * Sends every call while `held` keeps what they need, lets go once `waiting` of
 * them (all, unless told) are seen waiting in `statement`, and answers in the
 * order they were sent. A call that ends without waiting fails the case.
 */
export async function meetAtLock<T>(
  admin: Pick<AdminConnection, 'execute'>,
  held: readonly Held[],
  statement: string,
  calls: readonly (() => Promise<T>)[],
  waiting: number = calls.length,
): Promise<readonly T[]> {
  const sent = calls.map(async (call) => await call());
  const ended = Promise.allSettled(sent);
  try {
    await Promise.race([
      standing(admin, statement, waiting),
      ended.then(() => {
        throw new Error(`every caller ended and none was held in "${statement}"`);
      }),
    ]);
  } finally {
    await Promise.all(held.map(async (one) => await one.letGo()));
    await ended;
  }
  return await Promise.all(sent);
}

/** Holds the door one operation identity of one actor queues at (`enter`, #932). */
export async function holdOperationDoor(
  url: string,
  businessId: BusinessId | string,
  actorId: string,
  operationId: string,
): Promise<Held> {
  const identity = createHash('sha256').update(operationId).digest('hex');
  return await hold(url, businessId, async (tx) => {
    await advisoryLock(tx, `operation:${businessId.toLowerCase()}:${actorId}:${identity}`);
  });
}
