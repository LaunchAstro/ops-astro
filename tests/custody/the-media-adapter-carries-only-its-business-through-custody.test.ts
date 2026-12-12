// SPDX-License-Identifier: AGPL-3.0-only
import { afterAll, beforeAll, expect, it } from 'vitest';
import { custodyObjectStore } from '../../packages/core-custody/src/media-custody.ts';
import { openObjectWorld, uuidKey, within, type ObjectWorld } from './object-store-fake.ts';

let world: ObjectWorld;
beforeAll(async () => {
  world = await openObjectWorld({ lifecycleDays: 7 });
});
afterAll(async () => {
  await world.close();
});

it('uploads and reads binary bytes through custody, reporting an unverified digest', async () => {
  const key = uuidKey();
  const store = custodyObjectStore(world.custody, 'media_store', key.split('/')[0]!);
  const deadline = within(10_000);
  const opened = await store.open(key, deadline);
  expect(opened).toHaveProperty('uploadId');
  if ('refused' in opened) throw new Error('store refused');
  const signed = await store.signPart(key, opened.uploadId, 1, 300, deadline);
  expect(signed).toMatchObject({ method: 'PUT' });
  if ('refused' in signed) throw new Error('store refused');
  const body = new Uint8Array([0, 255, 128, 1, 2, 3]);
  expect((await world.sendSigned('PUT', signed.url, body)).status).toBe(200);
  expect(await store.listParts(key, opened.uploadId, deadline)).toEqual([
    { partNumber: 1, byteCount: 6 },
  ]);
  expect(await store.complete(key, opened.uploadId, [1], deadline)).toEqual({
    byteCount: 6,
    digest: null,
  });
  expect(await store.readRange(key, 0, 6, deadline)).toEqual(body);
  const playback = await store.signRead(key, 30, deadline);
  expect(playback).toMatchObject({ method: 'GET' });
  if ('refused' in playback) throw new Error('store refused');
  expect((await world.sendSigned('GET', playback.url)).status).toBe(200);
  expect(await store.abort(key, opened.uploadId, deadline)).toBe(false);
  expect(await store.remove(key, deadline)).toBe(true);
  expect(world.objects.has(key)).toBe(false);
});

it('refuses every other business key before asking custody', async () => {
  const asked: string[] = [];
  const store = custodyObjectStore(
    {
      object: (_ref, op) => {
        asked.push(op);
        return Promise.resolve({ kind: 'answer', answer: {} });
      },
    },
    'media_store',
    uuidKey().split('/')[0]!,
  );
  const key = uuidKey();
  const calls = [
    store.open(key),
    store.signPart(key, 'up', 1, 30),
    store.listParts(key, 'up'),
    store.complete(key, 'up', [1]),
    store.abort(key, 'up'),
    store.remove(key),
    store.signRead(key, 30),
    store.readRange(key, 0, 1),
  ];
  expect(await Promise.all(calls)).toEqual(calls.map(() => ({ refused: 'STORE_UNAVAILABLE' })));
  expect(asked).toEqual([]);
});

it('reads the bucket from its binding with its location and enabled unfiltered lifecycle', async () => {
  const store = custodyObjectStore(world.custody, 'media_store', uuidKey().split('/')[0]!);
  expect(await store.readBack()).toEqual({ bucket: 'review-media', location: 'oc', abortDays: 7 });
});

it.each([
  { kind: 'refused', code: 'SEND_LAPSED' },
  { kind: 'fault', fault: 'timeout', sent: true },
  { kind: 'fault', fault: 'withheld', sent: true },
  { kind: 'expired' },
  { kind: 'lost' },
  { kind: 'answer', answer: {} },
])('never reports an unknown upload or removal from an unavailable answer %j', async (answer) => {
  const key = uuidKey();
  const store = custodyObjectStore(
    {
      object: () =>
        Promise.resolve(
          answer as import('../../packages/core-custody/src/custody-object.ts').ObjectOutcome,
        ),
    },
    'media_store',
    key.split('/')[0]!,
  );
  expect(await store.abort(key, 'up')).toEqual({ refused: 'STORE_UNAVAILABLE' });
  expect(await store.remove(key)).toEqual({ refused: 'STORE_UNAVAILABLE' });
  expect(await store.listParts(key, 'up')).toEqual({ refused: 'STORE_UNAVAILABLE' });
});
