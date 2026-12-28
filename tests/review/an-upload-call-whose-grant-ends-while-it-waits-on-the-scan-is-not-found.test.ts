// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: C73 upload calls: parts, completion and abandon whose review grant ends while they wait on the asset lock of a landing scan answer NOT_FOUND, not UPLOAD_NOT_OPEN, and ask the store nothing (S2484-4).
//
// U89 (#2039, C73), Sol round 2 on #2484 (S2484-4): parts, completion and abandon
// each judge the caller's grant at the review's holder, then wait on the
// asset's row while a scan verdict is landing. A grant that ends during that
// wait covers nothing: each call answers NOT_FOUND, says nothing of the
// upload's state, and asks the store nothing. Each call runs on a connection
// of its own while a second holds the scan's lock, so the wait is a real one
// in Postgres.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import { c35World, type C35World } from './c35-world.ts';
import { mediaStoreDouble, type MediaStoreDouble } from './media-store-double.ts';
import { coveringOf, digestOf, mediaCalls, writerOf, type MediaCalls } from './media-world.ts';
import { PNG_BYTES } from './media-fixtures.ts';
import { connect } from '../../packages/core-records/src/tenancy/database.ts';
import {
  NO_JUDGE,
  abandonMediaUpload,
  completeMediaUpload,
  landMediaScan,
  mediaUploadParts,
} from '../../packages/core-records/src/index.ts';
import type { TenantQuery } from '../../packages/core-records/src/index.ts';

const serverUrl = databaseUrlFromEnvironment();
if (serverUrl === undefined)
  console.warn('C73 upload calls after a wait: DATABASE_URL is unset, so nothing below ran.');

let w: C35World;
let store: MediaStoreDouble;
let media: MediaCalls;

beforeAll(async () => {
  if (serverUrl === undefined) return;
  w = await c35World('c73uploadwait');
  store = mediaStoreDouble(16);
  media = mediaCalls(w, store);
}, 120_000);
afterAll(async () => {
  if (serverUrl !== undefined) await w.world.drop();
});

const PNG_DECLARED = {
  kind: 'image',
  type: 'image/png',
  codec: null,
  byteCount: PNG_BYTES.byteLength,
  digest: digestOf(PNG_BYTES),
} as const;

/** Until `pid` waits on a lock another backend holds; false when it never does. */
async function waits(pid: number): Promise<boolean> {
  for (let i = 0; i < 400; i += 1) {
    // oxlint-disable-next-line no-await-in-loop -- one probe at a time, each read after the last
    const [row] = await w.world.db.admin.execute<{ waiting: boolean }>(
      'select cardinality(pg_blocking_pids($1::int)) > 0 as waiting',
      [pid],
    );
    if (row?.waiting === true) return true;
    // oxlint-disable-next-line no-await-in-loop -- one probe at a time, each read after the last
    await new Promise((resolve) => {
      setTimeout(resolve, 25);
    });
  }
  return false;
}

const WRITE_GRANTS = `business_id = $1 and collection = 'review' and action = 'write'
        and subject_id = any($2::uuid[]) and revoked_at is null`;

/** The writer's review:write grants end two seconds from now, by the database's clock. */
const endWriteGrantsSoon = async (): Promise<void> => {
  await w.world.db.admin.execute(
    `update public.grants set expires_at = clock_timestamp() + interval '2 seconds'
      where ${WRITE_GRANTS}`,
    [w.world.business, [w.ava.personId, w.ava.actorId]],
  );
};

/** Waits, on the database's clock, until every one of the writer's review:write grants has ended. */
const untilWriteGrantsEnd = async (): Promise<boolean> => {
  await w.world.db.admin.execute('select pg_sleep(2.2)');
  const [row] = await w.world.db.admin.execute<{ ended: boolean }>(
    `select bool_and(expires_at < clock_timestamp()) as ended from public.grants
      where ${WRITE_GRANTS}`,
    [w.world.business, [w.ava.personId, w.ava.actorId]],
  );
  return row?.ended === true;
};

/** The one backend a single-connection pool runs on. */
async function backendOf(pool: ReturnType<typeof connect>): Promise<number> {
  const [backend] = await pool.withBusiness(
    w.world.business,
    async (tx) => await tx.query<{ pid: number }>('select pg_backend_pid() as pid'),
  );
  if (backend === undefined) throw new Error('each racer names its backend');
  return backend.pid;
}

type Call = (tx: TenantQuery, assetId: string) => Promise<unknown>;
const CALLS: Readonly<Record<'parts' | 'completion' | 'abandon', Call>> = {
  parts: async (tx, assetId) =>
    await mediaUploadParts(tx, { assetId, covering: coveringOf(w.ava), want: 1 }, store, NO_JUDGE),
  completion: async (tx, assetId) =>
    await completeMediaUpload(
      tx,
      { assetId, covering: coveringOf(w.ava), writer: writerOf(w.ava) },
      store,
      NO_JUDGE,
    ),
  abandon: async (tx, assetId) =>
    await abandonMediaUpload(tx, { assetId, covering: coveringOf(w.ava) }, store, NO_JUDGE),
};

describe.skipIf(serverUrl === undefined)('C73 upload calls that wait on a landing scan', () => {
  it('C73 a grant that ends while parts, completion or abandon waits on the asset is NOT_FOUND', async () => {
    const held = await media.upload(w.ava, w.taskA, PNG_DECLARED, PNG_BYTES);
    if (!('reviewId' in held.completed)) throw new Error('the clean upload completed');
    const names = Object.keys(CALLS) as (keyof typeof CALLS)[];
    const scanner = connect(w.world.db.appUrl, { max: 1 });
    const racers = names.map(() => connect(w.world.db.appUrl, { max: 1 }));
    try {
      const pids = await Promise.all(racers.map(async (racer) => await backendOf(racer)));
      const callsBefore = store.calls.length;
      let answers: Promise<unknown[]> | undefined;
      const seen = await scanner.withBusiness(w.world.business, async (tx) => {
        await landMediaScan(
          tx,
          { assetId: held.assetId, engine: 'test-engine', verdict: 'passed' },
          store,
        );
        await endWriteGrantsSoon();
        answers = Promise.all(
          names.map(
            async (name, index) =>
              await racers[index]!.withBusiness(
                w.world.business,
                async (racer) => await CALLS[name](racer, held.assetId),
              ),
          ),
        );
        const waited = await Promise.all(pids.map(async (pid) => await waits(pid)));
        return { waited, ended: await untilWriteGrantsEnd() };
      });
      expect(seen).toStrictEqual({ waited: [true, true, true], ended: true });
      const got = await answers;
      expect(Object.fromEntries(names.map((name, index) => [name, got?.[index]]))).toStrictEqual({
        parts: { code: 'NOT_FOUND' },
        completion: { code: 'NOT_FOUND' },
        abandon: { code: 'NOT_FOUND' },
      });
      expect(store.calls.slice(callsBefore)).toStrictEqual([]);
    } finally {
      await Promise.all([scanner.close(), ...racers.map(async (racer) => await racer.close())]);
    }
  });
});
