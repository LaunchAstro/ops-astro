// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant isolation: #2123 (Sol S2799-1): the durable media upload limits count a start that committed after waiting past the window, and refuse by person and by the business's bytes of a day.
//
// #2123 (D2123-5, Sol's S2799-1): the media upload limits count every start that committed inside
// the window, timed when its row was written, after its lock waits. Two starts of one person wait
// on the task's row past a short window; released, one applies and the other is refused
// `QUOTA_EXCEEDED` with no second store call, as two starts sent at once without a wait are. A
// row timed at its transaction's start would already have left the window and let both through.
// Each limit refuses by its own name: per person when the credential's limit has room, and the
// business's declared bytes in a day.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import { hold } from '../support/lock-waits.ts';
import type { CommandResult } from '../../packages/core-commands/src/commands/register-store.ts';
import { isCommandRefusal } from '../../packages/core-commands/src/commands/refusal.ts';
import {
  QUOTAS,
  createQuotaGate,
  withQuotaScope,
  type MediaUploadLimits,
} from '../../packages/core-records/src/identity/quota.ts';
import { connect, type Database } from '../../packages/core-records/src/tenancy/database.ts';
import { c35World, type C35World } from './c35-world.ts';
import { BODY, mediaCommands, mediaStore, outcome } from './media-command-world.ts';

const serverUrl = databaseUrlFromEnvironment();
if (serverUrl === undefined) console.warn('#2123 media upload limits: DATABASE_URL is unset.');

let w: C35World;

beforeAll(async () => {
  if (serverUrl === undefined) return;
  w = await c35World('m2123limits');
}, 120_000);
afterAll(async () => {
  if (serverUrl !== undefined) await w.world.drop();
});

const LOOSE: MediaUploadLimits = {
  windowMs: 3_600_000,
  actor: 1000,
  person: 1000,
  business: 1000,
  businessBytesPerDay: 1024 ** 3,
};

/** Ava's start on task A under `limits`, on `db` when given. */
async function startUnder(
  limits: Partial<MediaUploadLimits>,
  store = mediaStore(),
  db?: Database,
): Promise<CommandResult> {
  const gate = createQuotaGate({ limits: { ...QUOTAS, mediaUploads: { ...LOOSE, ...limits } } });
  return await withQuotaScope(
    gate,
    async () =>
      await mediaCommands(w, store).start(w.ava, w.taskA, {}, db === undefined ? {} : { db }),
  );
}

const refusedAs = (result: CommandResult): unknown[] =>
  isCommandRefusal(result) ? [result.code, ...result.names] : ['applied'];

/** The pids of `dbs`' backends, and a wait until each waits on a lock. */
async function backends(dbs: readonly Database[]) {
  const pids = await Promise.all(
    dbs.map(
      async (db) =>
        await db.withBusiness(
          w.world.business,
          async (tx) => (await tx.query<{ pid: number }>('select pg_backend_pid() as pid'))[0]!.pid,
        ),
    ),
  );
  return async (): Promise<void> => {
    for (let attempt = 0; attempt < 500; attempt += 1) {
      // oxlint-disable-next-line no-await-in-loop -- polls, one look at a time
      const [row] = await w.world.db.admin.execute<{ n: number }>(
        `select count(*)::int as n from pg_stat_activity
          where pid = any($1::int[]) and wait_event_type = 'Lock'`,
        [pids],
      );
      if (row?.n === pids.length) return;
      // oxlint-disable-next-line no-await-in-loop -- polls, one look at a time
      await w.world.db.admin.execute('select pg_sleep(0.01)');
    }
    throw new Error('the starts never waited on the task');
  };
}

async function afterALockWait(): Promise<void> {
  const dbs = [connect(w.world.db.appUrl), connect(w.world.db.appUrl)];
  const store = mediaStore();
  const limits = { windowMs: 500, actor: 1, person: 1, business: 1 };
  try {
    const waiting = await backends(dbs);
    const held = await hold(w.world.db.appUrl, w.world.business, async (tx) => {
      await tx.query('select 1 from public.records where business_id = $1 and id = $2 for update', [
        tx.businessId,
        w.taskA,
      ]);
    });
    const sent = dbs.map(async (db) => await startUnder(limits, store, db));
    await waiting();
    // The window passes while both wait: a row timed before the wait is out of it at the count.
    await w.world.db.admin.execute('select pg_sleep(1)');
    await held.letGo();
    const answers = (await Promise.all(sent)).map((answer) => outcome(answer)).toSorted();
    expect(answers).toStrictEqual(['QUOTA_EXCEEDED', 'applied']);
    expect(store.calls).toStrictEqual(['open']);
  } finally {
    await Promise.all(dbs.map(async (db) => await db.close()));
  }
}

describe.skipIf(serverUrl === undefined)('media upload limits', () => {
  it('count a start that committed after waiting on the task past the window', afterALockWait);

  it('refuse past the person limit while the credential has room', async () => {
    const store = mediaStore();
    await w.world.db.admin.execute('select pg_sleep(0.6)');
    const limits = { windowMs: 500, actor: 5, person: 1, business: 5 };
    expect(outcome(await startUnder(limits, store))).toBe('applied');
    expect(refusedAs(await startUnder(limits, store))).toStrictEqual([
      'QUOTA_EXCEEDED',
      'mediaUploads',
      'person',
    ]);
  });

  it('refuse past the business bytes of a day', async () => {
    const [row] = await w.world.db.admin.execute<{ bytes: number }>(
      `select coalesce(sum(declared_bytes), 0)::int as bytes
         from public.review_media_assets where business_id = $1`,
      [w.world.business],
    );
    const limits = { businessBytesPerDay: (row?.bytes ?? 0) + BODY.length + BODY.length - 1 };
    expect(outcome(await startUnder(limits))).toBe('applied');
    expect(refusedAs(await startUnder(limits))).toStrictEqual([
      'QUOTA_EXCEEDED',
      'mediaUploads',
      'businessBytes',
    ]);
  });
});
