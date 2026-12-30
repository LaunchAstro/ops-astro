// SPDX-License-Identifier: AGPL-3.0-only
//
// Callers of one client that truly meet (#2739). An API of the test world has one database
// connection, so two requests sent to it together reach the database one after the other. Here
// each request has an API and a connection of its own, a further connection holds the client's
// row, and it lets go only once the database shows every one of them waiting for that row. Two
// writes of one Docs page (#4234) meet the same way, at the page's row.

import { setTimeout as delay } from 'node:timers/promises';
import { rebuildApi, type Answer, type World } from '../acceptance/world.ts';
import { harness } from '../authority/c32-clients-world.ts';
import { hold } from '../support/lock-waits.ts';

/** The client lock's own words (`clientOf`), where a command on a voice pack waits. */
export const CLIENT_LOCK = 'for update of c';

type Send = (api: World['api']) => Promise<Answer>;

/** A row of alpha's, and words of every statement that waits for it. */
interface Row {
  readonly table: 'clients' | 'docs_pages';
  readonly id: string;
  readonly words: string;
}

/**
 * Waits until `count` backends wait at the row's lock in one look. The first in the queue waits
 * on the holder's transaction and the next on the row's place behind it, so any lock wait counts.
 */
async function allWaiting(count: number, words: string): Promise<void> {
  let seen = 0;
  for (let attempt = 0; attempt < 500; attempt += 1) {
    // oxlint-disable-next-line no-await-in-loop -- polls, one look at a time
    const [row] = await harness.world.db.admin.execute<{ readonly n: number }>(
      `select count(*)::int as n from pg_stat_activity
        where datname = current_database() and pid <> pg_backend_pid()
          and wait_event_type = 'Lock' and strpos(query, $1) > 0`,
      [words],
    );
    seen = row?.n ?? 0;
    if (seen === count) return;
    // oxlint-disable-next-line no-await-in-loop -- polls, one look at a time
    await delay(10);
  }
  throw new Error(`${seen} of ${count} requests waited in "${words}"`);
}

/**
 * Sends every request while the row is held, lets go once all of them are seen waiting for it, and
 * gives their answers in the order sent.
 */
async function atRowLock(row: Row, requests: readonly Send[]): Promise<readonly Answer[]> {
  const { world } = harness;
  const held = await hold(world.db.appUrl, world.alpha, async (tx) => {
    const rows = await tx.query(
      `select 1 from public.${row.table} where business_id = $1 and id = $2::uuid for update`,
      [tx.businessId, row.id],
    );
    if (rows.length !== 1) throw new Error(`no row of ${row.table} to hold`);
  });
  const servers = requests.map((send) => ({ send, server: rebuildApi(world) }));
  const sent = servers.map(async ({ send, server }) => await send(server.api));
  const ended = Promise.allSettled(sent);
  try {
    await allWaiting(requests.length, row.words);
  } finally {
    await held.letGo();
    await ended;
    await Promise.all(servers.map(async ({ server }) => await server.close()));
  }
  return await Promise.all(sent);
}

/** Requests that each wait for one client's row. */
export const atClientLock = async (
  clientId: string,
  requests: readonly Send[],
): Promise<readonly Answer[]> =>
  await atRowLock({ table: 'clients', id: clientId, words: CLIENT_LOCK }, requests);

const pairOf = ([one, other]: readonly Answer[]): readonly [Answer, Answer] => {
  if (one === undefined || other === undefined) throw new Error('two requests, two answers');
  return [one, other];
};

/** The same for two requests, their answers as a pair. */
export const twoAtClientLock = async (
  clientId: string,
  first: Send,
  second: Send,
): Promise<readonly [Answer, Answer]> => pairOf(await atClientLock(clientId, [first, second]));

/** Two requests that each wait for one Docs page's row. */
export async function twoAtPageLock(
  pageId: string,
  first: Send,
  second: Send,
): Promise<readonly [Answer, Answer]> {
  const row: Row = { table: 'docs_pages', id: pageId, words: 'public.docs_pages' };
  return pairOf(await atRowLock(row, [first, second]));
}
