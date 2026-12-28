// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite conformance: Exercises real custody media commands and the bounded business chain lock.
import { admitCompleted } from '../../packages/core-records/src/review/upload-contract.ts';
import { DATABASE_STORAGE } from '../../packages/core-records/src/review/storage.ts';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { withMediaStore, type MediaStoreSource } from '../../packages/core-commands/src/index.ts';
import { executeCommand } from '../../packages/core-commands/src/commands/envelope.ts';
import { connect } from '../../packages/core-records/src/index.ts';
import { startMediaCustody } from '../../packages/core-custody/src/media-process.ts';
import { startCustody, type ProcessCustody } from '../../packages/core-custody/src/custody.ts';
import { custodyObjectStore } from '../../packages/core-custody/src/media-custody.ts';
import { openObjectWorld, storeEntry, within } from '../custody/object-store-fake.ts';
import { c35World, type C35World } from './c35-world.ts';
import { applied, BODY, outcome } from './media-command-world.ts';
import { mediaStoreDouble, type MediaStoreDouble } from './media-store-double.ts';
import { renderOf } from './media-world.ts';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';

if (databaseUrlFromEnvironment() === undefined)
  throw new Error('This proof requires a test database');
let world: C35World;
beforeAll(async () => {
  world = await c35World('mediacustody');
}, 120_000);
afterAll(async () => {
  await world?.world.drop();
});

it('uploads through the real custody child and removes an object whose digest is unverified', async () => {
  const remote = await openObjectWorld();
  const call = async (body: object) =>
    await withMediaStore(
      (businessId) => custodyObjectStore(remote.custody, 'media_store', businessId),
      async () =>
        await executeCommand(world.world.db.app, world.world.business, world.ava.presented, 'api', {
          operationId: randomUUID(),
          ...body,
        } as never),
    );
  try {
    const started = applied(
      await call({ command: 'media.upload_start', taskId: world.taskA, ...renderOf(BODY) }),
      'start',
    );
    const parts = applied(
      await call({ command: 'media.upload_parts', assetId: started['assetId'], want: 1 }),
      'parts',
    );
    const signed = parts['signed'] as { url: string }[];
    expect((await remote.sendSigned('PUT', signed[0]!.url, BODY)).status).toBe(200);
    const completionId = randomUUID();
    expect(
      outcome(
        await call({
          command: 'media.upload_complete',
          assetId: started['assetId'],
          operationId: completionId,
        }),
      ),
    ).toBe('UPLOAD_UNVERIFIED');
    expect(remote.objects.size).toBe(0);
    expect(await world.count('review_revisions', world.world.business)).toBe(0);
    expect(await world.world.auditFor(completionId)).toEqual([
      { outcome: 'refused', code: 'UPLOAD_UNVERIFIED' },
    ]);
    expect(JSON.stringify([started, parts]).includes(remote.secret)).toBe(false);
  } finally {
    await remote.close();
  }
});

const command = async (store: MediaStoreSource, body: object, budgetMs = 30_000) =>
  await withMediaStore(
    store,
    async () =>
      await executeCommand(world.world.db.app, world.world.business, world.ava.presented, 'api', {
        operationId: randomUUID(),
        ...body,
      } as never),
    budgetMs,
  );

async function competitor() {
  const db = connect(world.world.db.appUrl, { max: 1 });
  const [backend] = await db.withBusiness(
    world.world.business,
    async (tx) => await tx.query<{ pid: number }>('select pg_backend_pid() as pid'),
  );
  return {
    pid: backend!.pid,
    close: async () => await db.close(),
    run: async () =>
      await executeCommand(db, world.world.business, world.ava.presented, 'api', {
        command: 'task.create',
        operationId: randomUUID(),
        fields: { title: 'after a stalled upload' },
      }),
  };
}
async function blocked(pid: number, timeout: number) {
  await expect
    .poll(
      async () => {
        const [row] = await world.world.db.admin.execute<{ blocked: boolean }>(
          `select exists (select 1 from pg_locks where pid = $1 and locktype = 'advisory' and not granted) as blocked`,
          [pid],
        );
        return row?.blocked;
      },
      { timeout },
    )
    .toBe(true);
}
function signal() {
  let entered!: () => void;
  const reached = new Promise<void>((resolve) => {
    entered = resolve;
  });
  return { entered, reached };
}
async function heldStore(mode: string) {
  const remote = await openObjectWorld();
  let child: ProcessCustody | undefined;
  const carrier =
    mode === 'paused'
      ? await startMediaCustody(
          {
            credentialsFile: remote.writeCredentials([storeEntry('media_store', remote.secret)]),
            destinations: [{ key: 'media_store', origin: remote.origin, post: false }],
          },
          async (config) => {
            child = await startCustody(config);
            return child;
          },
        )
      : remote.custody;
  const { entered, reached } = signal();
  const store = custodyObjectStore(
    {
      object: async (...args) => {
        entered();
        return await carrier.object(...args);
      },
    },
    'media_store',
    world.world.business,
  );
  if (mode === 'holding') remote.hold();
  else process.kill(child!.pid, 'SIGSTOP');
  return { remote, carrier, store, reached };
}

it.each(['holding', 'paused'])(
  'a %s store call frees the business chain within the command budget and grace',
  async (mode) => {
    const { remote, carrier, store, reached } = await heldStore(mode);
    const other = await competitor();
    const budget = 2000;
    const began = Date.now();
    const slow = command(
      store,
      { command: 'media.upload_start', taskId: world.taskA, ...renderOf(BODY) },
      budget,
    );
    try {
      await reached;
      let settled = false;
      const following = other.run().then((result) => {
        settled = true;
        return result;
      });
      await blocked(other.pid, 1500);
      expect(settled).toBe(false);
      expect(outcome(await slow)).toBe('STORE_REFUSED');
      expect(outcome(await following)).toBe('applied');
      expect(Date.now() - began).toBeLessThan(budget + 1500);
      expect(remote.seen.some((seen) => seen.query.includes('uploads'))).toBe(mode === 'holding');
      if (mode === 'paused') {
        expect((await carrier.object('media_store', 'locate', {}, within(5000))).kind).toBe(
          'answer',
        );
        expect(remote.seen.some((seen) => seen.query.includes('uploads'))).toBe(false);
      }
    } finally {
      await slow;
      await other.close();
      await carrier.stop();
      await remote.close();
    }
  },
);

async function movieAcrossRanges() {
  const free = new Uint8Array(128 * 1024);
  new DataView(free.buffer).setUint32(0, free.byteLength);
  free.set(new TextEncoder().encode('free'), 4);
  const ftypLength = new DataView(BODY.buffer, BODY.byteOffset).getUint32(0);
  const body = new Uint8Array(
    Buffer.concat([
      BODY.subarray(0, ftypLength),
      ...Array.from({ length: 12 }, () => free),
      BODY.subarray(ftypLength),
    ]),
  );
  expect(
    await admitCompleted(
      {
        ...DATABASE_STORAGE,
        readRange: (_key, from, length) => Promise.resolve(body.slice(from, from + length)),
      },
      'control',
      renderOf(body),
    ),
  ).toMatchObject({ verdict: 'quarantined' });
  return body;
}
async function uploadRanges(store: MediaStoreDouble) {
  const body = await movieAcrossRanges();
  const started = applied(
    await command(store, { command: 'media.upload_start', taskId: world.taskA, ...renderOf(body) }),
    'start',
  );
  const parts = applied(
    await command(store, { command: 'media.upload_parts', assetId: started['assetId'], want: 1 }),
    'parts',
  );
  const signed = parts['signed'] as { url: string }[];
  expect(store.send('PUT', signed[0]!.url, body).status).toBe(200);
  return started['assetId'];
}
function delayRanges(store: MediaStoreDouble) {
  const read = store.readRange.bind(store);
  const { entered, reached } = signal();
  let reads = 0;
  store.readRange = async (...args) => {
    entered();
    await new Promise((resolve) => {
      setTimeout(resolve, 60);
    });
    reads++;
    return await read(...args);
  };
  return { reached, reads: () => reads };
}
it('many successful probe ranges share the lock budget and leave a recoverable upload', async () => {
  const store = mediaStoreDouble(2 * 1024 * 1024);
  const assetId = await uploadRanges(store);
  const slow = delayRanges(store);
  const other = await competitor();
  const began = Date.now();
  const completing = command(store, { command: 'media.upload_complete', assetId }, 500);
  try {
    await slow.reached;
    const following = other.run();
    await blocked(other.pid, 400);
    expect(outcome(await completing)).toBe('STORE_REFUSED');
    expect(outcome(await following)).toBe('applied');
    expect(Date.now() - began).toBeLessThan(2000);
    expect(slow.reads()).toBeGreaterThanOrEqual(3);
    expect(store.objects.size).toBe(1);
    expect(await world.count('review_revisions', world.world.business)).toBe(0);
    expect(outcome(await command(store, { command: 'media.upload_abandon', assetId }))).toBe(
      'applied',
    );
    expect(store.objects.size).toBe(0);
  } finally {
    await completing;
    await other.close();
  }
});
