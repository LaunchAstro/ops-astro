// SPDX-License-Identifier: AGPL-3.0-only
//
// Callers of one client that truly meet (#2739). An API of the test world has one database
// connection, so two requests sent to it together reach the database one after the other. Here
// each request has an API and a connection of its own, a further connection holds the client's
// row, and it lets go only once the database shows every one of them waiting for that row.

import { setTimeout as delay } from 'node:timers/promises';
import { rebuildApi, type Answer, type World } from '../acceptance/world.ts';
import { harness } from '../authority/c32-clients-world.ts';
import { hold } from '../support/lock-waits.ts';

/** The client lock's own words (`clientOf`), where a command on a voice pack waits. */
export const CLIENT_LOCK = 'for update of c';

/**
 * Waits until `count` backends wait at the client lock in one look. The first in the queue waits
 * on the holder's transaction and the next on the row's place behind it, so any lock wait counts.
 */
async function allWaiting(count: number): Promise<void> {
  let seen = 0;
  for (let attempt = 0; attempt < 500; attempt += 1) {
    // oxlint-disable-next-line no-await-in-loop -- polls, one look at a time
    const [row] = await harness.world.db.admin.execute<{ readonly n: number }>(
      `select count(*)::int as n from pg_stat_activity
        where datname = current_database() and pid <> pg_backend_pid()
          and wait_event_type = 'Lock' and strpos(query, $1) > 0`,
      [CLIENT_LOCK],
    );
    seen = row?.n ?? 0;
    if (seen === count) return;
    // oxlint-disable-next-line no-await-in-loop -- polls, one look at a time
    await delay(10);
  }
  throw new Error(`${seen} of ${count} requests waited at the client lock`);
}

/**
 * Sends every request while the row of alpha's client is held, lets go once all of them are seen
 * waiting for it, and gives their answers in the order sent.
 */
export async function atClientLock(
  clientId: string,
  requests: readonly ((api: World['api']) => Promise<Answer>)[],
): Promise<readonly Answer[]> {
  const { world } = harness;
  const held = await hold(world.db.appUrl, world.alpha, async (tx) => {
    const rows = await tx.query(
      'select 1 from public.clients where business_id = $1 and id = $2::uuid for update',
      [tx.businessId, clientId],
    );
    if (rows.length !== 1) throw new Error('no client row to hold');
  });
  const servers = requests.map((send) => ({ send, server: rebuildApi(world) }));
  const sent = servers.map(async ({ send, server }) => await send(server.api));
  const ended = Promise.allSettled(sent);
  try {
    await allWaiting(requests.length);
  } finally {
    await held.letGo();
    await ended;
    await Promise.all(servers.map(async ({ server }) => await server.close()));
  }
  return await Promise.all(sent);
}

/** The same for two requests, their answers as a pair. */
export async function twoAtClientLock(
  clientId: string,
  first: (api: World['api']) => Promise<Answer>,
  second: (api: World['api']) => Promise<Answer>,
): Promise<readonly [Answer, Answer]> {
  const [one, other] = await atClientLock(clientId, [first, second]);
  if (one === undefined || other === undefined) throw new Error('two requests, two answers');
  return [one, other];
}
