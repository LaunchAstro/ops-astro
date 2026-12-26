// SPDX-License-Identifier: AGPL-3.0-only
//
// Two transactions that each resolve several identifiers, run so that they
// overlap: each is held after its first observation until both have made
// theirs, or until one has and the other waits on an advisory lock for it. A
// run that reaches neither state throws rather than passing quietly.

import { resolveIdentifier } from '../../packages/core-records/src/identity/identifier-resolution.ts';
import type {
  AdminConnection,
  Database,
  TenantQuery,
} from '../../packages/core-records/src/tenancy/database.ts';

export function signal(): { readonly promise: Promise<void>; readonly resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((open) => {
    resolve = open;
  });
  return { promise, resolve };
}

/** Attach one observed address, and answer the person it reached. */
async function personReached(tx: TenantQuery, value: string): Promise<string> {
  const result = await resolveIdentifier(tx, { kind: 'email', value, sourceSystem: 'import' });
  if (result.outcome !== 'attached') throw new Error('expected attached');
  return result.personId;
}

async function overlap(
  admin: AdminConnection,
  pids: readonly number[],
  arrived: () => number,
  deadline = Date.now() + 10_000,
): Promise<void> {
  if (arrived() === 2) return;
  const [waiting] = await admin.execute<{ n: string }>(
    `select count(*)::text as n from pg_stat_activity
      where pid = any($1::int[]) and wait_event_type = 'Lock' and wait_event = 'advisory'`,
    [pids],
  );
  if (arrived() === 1 && Number(waiting?.n) === 1) return;
  if (Date.now() > deadline)
    throw new Error('neither both first observations nor an advisory waiter appeared');
  await new Promise<void>((resolve) => {
    setTimeout(resolve, 25);
  });
  await overlap(admin, pids, arrived, deadline);
}

/** How each batch ended, and the people it reached in its own order. */
export async function runTwoBatches(
  {
    admin,
    apps,
    business,
  }: {
    readonly admin: AdminConnection;
    readonly apps: readonly [Database, Database];
    readonly business: string;
  },
  orders: readonly [readonly string[], readonly string[]],
): Promise<{ readonly endings: readonly string[]; readonly people: readonly string[][] }> {
  const pids: number[] = [];
  const gate = signal();
  let arrived = 0;
  const batch = (app: Database, [first = '', ...rest]: readonly string[]) =>
    app.withBusiness(business, async (tx) => {
      const [backend] = await tx.query<{ pid: number }>('select pg_backend_pid() as pid');
      if (backend === undefined) throw new Error('missing backend');
      pids.push(backend.pid);
      const person = await personReached(tx, first);
      arrived += 1;
      await gate.promise;
      // Sent together, run in order: a transaction has one connection.
      return [person, ...(await Promise.all(rest.map((value) => personReached(tx, value))))];
    });
  const calls = Promise.allSettled([batch(apps[0], orders[0]), batch(apps[1], orders[1])]);
  try {
    await overlap(admin, pids, () => arrived);
  } finally {
    gate.resolve();
  }
  const results = await calls;
  return {
    endings: results.map((result) =>
      result.status === 'fulfilled' ? 'committed' : String(result.reason),
    ),
    people: results.map((result) => (result.status === 'fulfilled' ? result.value : [])),
  };
}
