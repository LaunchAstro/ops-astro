// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: #2123 races on independent backends queued on the asset lock: two completions make one revision; abandon and complete in either order leave one consistent outcome; parts and abandon in either order leave the upload abandoned with nothing stored.
//
// #2123 (D2123-7's races): media upload commands that race on one upload, each through the real
// envelope on a Postgres backend of its own, queued behind a fixture holding the asset's row
// until every one waits (as `pg_stat_activity` reports, never a sleep). Two completions of one
// upload make one revision and one stored object, the second refused `UPLOAD_NOT_OPEN`. An
// abandon ahead of a completion leaves no revision and nothing in the store; a completion ahead
// of an abandon leaves its revision and its object, the abandon refused. A parts ask ahead of an
// abandon signs parts the abandon then makes worthless; an abandon ahead of a parts ask signs
// nothing. No interleaving leaves a revision with no stored object, or an abandoned upload the
// store still holds.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setTimeout as delay } from 'node:timers/promises';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import { hold } from '../support/lock-waits.ts';
import type { CommandResult } from '../../packages/core-commands/src/commands/register-store.ts';
import { connect, type Database } from '../../packages/core-records/src/tenancy/database.ts';
import { c35World, type C35World } from './c35-world.ts';
import type { MediaStoreDouble } from './media-store-double.ts';
import {
  assetState,
  mediaCommands,
  outcome,
  type At,
  type MediaCommands,
  mediaStore,
} from './media-command-world.ts';

const serverUrl = databaseUrlFromEnvironment();
if (serverUrl === undefined) console.warn('#2123 media races: DATABASE_URL is unset.');

let w: C35World;
let store: MediaStoreDouble;
let media: MediaCommands;

beforeAll(async () => {
  if (serverUrl === undefined) return;
  w = await c35World('m2123race');
  store = mediaStore();
  media = mediaCommands(w, store);
}, 120_000);
afterAll(async () => {
  if (serverUrl !== undefined) await w.world.drop();
});

type Call = (at: At) => Promise<CommandResult>;

const backendOf = async (db: Database): Promise<number> =>
  (
    await db.withBusiness(
      w.world.business,
      async (tx) => await tx.query<{ pid: number }>('select pg_backend_pid() as pid'),
    )
  )[0]!.pid;

/** Until `count` of `pids` wait on a lock, as Postgres reports it. */
async function lockWaits(pids: readonly number[], count: number): Promise<void> {
  for (let attempt = 0; attempt < 500; attempt += 1) {
    // oxlint-disable-next-line no-await-in-loop -- polls, one look at a time
    const [row] = await w.world.db.admin.execute<{ n: number }>(
      `select count(*)::int as n from pg_stat_activity
        where pid = any($1::int[]) and wait_event_type = 'Lock'`,
      [pids],
    );
    if ((row?.n ?? 0) >= count) return;
    // oxlint-disable-next-line no-await-in-loop -- polls, one look at a time
    await delay(10);
  }
  throw new Error(`${String(count)} calls never waited`);
}

/**
 * `calls` queued in order behind a fixture holding `assetId`'s row, each on a backend of its
 * own and each seen waiting before the next is sent, then let go together: their outcomes.
 */
async function queued(assetId: string, calls: readonly Call[]): Promise<readonly string[]> {
  const own = calls.map(() => connect(w.world.db.appUrl, { max: 1 }));
  try {
    const pids = await Promise.all(own.map(async (db) => await backendOf(db)));
    const row = await hold(w.world.db.appUrl, w.world.business, async (tx) => {
      await tx.query(
        'select 1 from public.review_media_assets where business_id = $1 and id = $2 for update',
        [tx.businessId, assetId],
      );
    });
    const sent: Promise<CommandResult>[] = [];
    try {
      for (const [index, call] of calls.entries()) {
        sent.push(call({ db: own[index]! }));
        // oxlint-disable-next-line no-await-in-loop -- each joins the queue before the next
        await lockWaits(pids, index + 1);
      }
    } finally {
      await row.letGo();
    }
    return (await Promise.all(sent)).map((answer) => outcome(answer));
  } finally {
    await Promise.all(own.map(async (db) => await db.close()));
  }
}

const complete =
  (assetId: string): Call =>
  async (at) =>
    await media.complete(w.ava, assetId, at);
const abandon =
  (assetId: string): Call =>
  async (at) =>
    await media.abandon(w.ava, assetId, at);
const parts =
  (assetId: string): Call =>
  async (at) =>
    await media.parts(w.ava, assetId, 4, at);

/** The upload's revisions, its state, and whether the store holds its object. */
async function left(assetId: string) {
  const [row] = await w.world.db.admin.execute<{ revisions: number; key: string }>(
    `select (select count(*)::int from public.review_revisions v
              where v.id = a.planned_revision_id) as revisions, a.object_key as key
       from public.review_media_assets a where a.id = $1`,
    [assetId],
  );
  return {
    revisions: row?.revisions,
    state: await assetState(w, assetId),
    stored: store.objects.has(String(row?.key)),
  };
}

/** A parts ask and an abandon on one upload, queued in each order. */
async function partsAndAbandon(): Promise<void> {
  const first = await media.sent(w.taskA);
  expect(await queued(first.assetId, [parts(first.assetId), abandon(first.assetId)])).toEqual([
    'applied',
    'applied',
  ]);
  const second = await media.sent(w.taskA);
  expect(await queued(second.assetId, [abandon(second.assetId), parts(second.assetId)])).toEqual([
    'applied',
    'UPLOAD_NOT_OPEN',
  ]);
  for (const assetId of [first.assetId, second.assetId]) {
    // oxlint-disable-next-line no-await-in-loop -- read one at a time
    expect(await left(assetId)).toStrictEqual({
      revisions: 0,
      state: 'abandoned',
      stored: false,
    });
  }
}

describe.skipIf(serverUrl === undefined)('media commands racing on one upload', () => {
  it('two completions of one upload make one revision and one object', async () => {
    const { assetId } = await media.sent(w.taskA);
    expect(await queued(assetId, [complete(assetId), complete(assetId)])).toStrictEqual([
      'applied',
      'UPLOAD_NOT_OPEN',
    ]);
    expect(await left(assetId)).toStrictEqual({ revisions: 1, state: 'completed', stored: true });
  });

  it('an abandon ahead of a completion leaves no revision and nothing stored', async () => {
    const { assetId } = await media.sent(w.taskA);
    expect(await queued(assetId, [abandon(assetId), complete(assetId)])).toStrictEqual([
      'applied',
      'UPLOAD_NOT_OPEN',
    ]);
    expect(await left(assetId)).toStrictEqual({
      revisions: 0,
      state: 'abandoned',
      stored: false,
    });
  });

  it('a completion ahead of an abandon keeps its revision and its object', async () => {
    const { assetId } = await media.sent(w.taskA);
    expect(await queued(assetId, [complete(assetId), abandon(assetId)])).toStrictEqual([
      'applied',
      'UPLOAD_NOT_OPEN',
    ]);
    expect(await left(assetId)).toStrictEqual({ revisions: 1, state: 'completed', stored: true });
  });

  it('a parts ask and an abandon in either order leave the upload abandoned', partsAndAbandon);
});
