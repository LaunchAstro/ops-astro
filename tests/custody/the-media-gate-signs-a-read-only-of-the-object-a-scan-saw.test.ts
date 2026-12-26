// SPDX-License-Identifier: AGPL-3.0-only
//
// A file's whole way through the hosted media gate (#4003), as the API will
// use it: the app's client, custody's adapter over it, the gate's handler and
// a local S3-shaped store that checks each signature. An upload is opened,
// sent, listed, completed, read and removed. A download is tied to the bytes
// the scan saw: an object replaced by another of the same length, or gone,
// gives no link. A link opens its own object and no other, and only for its
// life. Another business's key is refused before the gate hears of it.

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { custodyObjectStore, storeTag } from '../../packages/core-custody/src/index.ts';
import { commandMediaStore, type ObjectTransfers } from '../../packages/core-records/src/index.ts';
import { BUCKET } from './object-store-server.ts';
import { gateKey, openGateWorld, type GateWorld } from './media-gate-world.ts';

let world: GateWorld;
beforeAll(async () => {
  world = await openGateWorld();
});
afterAll(async () => {
  await world?.close();
});

const business = randomUUID();
/** The store as one of the app's commands holds it, over the app's client and the gate. */
const storeOf = (): ObjectTransfers =>
  commandMediaStore(custodyObjectStore({ object: world.client }, 'media', business));
const sent = async (method: 'PUT' | 'GET', url: string, body?: Uint8Array): Promise<Response> =>
  await fetch(url, { method, ...(body === undefined ? {} : { body: Buffer.from(body) }) });
const ready = <T extends object>(answer: T): Exclude<T, { readonly refused: unknown }> => {
  if ('refused' in answer) throw new Error(`refused: ${String(answer.refused)}`);
  return answer as Exclude<T, { readonly refused: unknown }>;
};

/** A file stored as it is, and the tag the scanner reads from its own download of it. */
async function scanned(body: Uint8Array): Promise<{ key: string; tag: string }> {
  const key = gateKey(business);
  world.store.objects.set(key, body);
  const told = await world.ask('scanner', 'sign_read', { key, lifeSeconds: 300 });
  const { url } = (told.body as { answer: { url: string } }).answer;
  const read = await sent('GET', url);
  expect(new Uint8Array(await read.arrayBuffer())).toEqual(body);
  return { key, tag: storeTag(read.headers.get('etag') ?? undefined) ?? '' };
}

it('a file is opened, sent, listed, completed, read, downloaded and removed through the gate', async () => {
  const store = storeOf();
  const key = gateKey(business);
  const body = new Uint8Array([0, 255, 128, 1, 2, 3]);
  const { uploadId } = ready(await store.open(key));
  expect(await store.head(key)).toEqual({ absent: true });
  const part = ready(await store.signPart(key, uploadId, 1, 300));
  // Path-style, so a page's rule can name the one bucket: `origin/bucket/`.
  expect(part.url.startsWith(`${world.store.origin}/${BUCKET}/${key}?`)).toBe(true);
  expect((await sent('PUT', part.url, body)).status).toBe(200);
  expect(await store.listParts(key, uploadId)).toEqual([{ partNumber: 1, byteCount: 6 }]);
  expect(await store.complete(key, uploadId, [1])).toEqual({ byteCount: 6, digest: null });
  expect(await store.listParts(key, uploadId)).toEqual({ refused: 'UPLOAD_UNKNOWN' });
  expect(await store.complete(key, uploadId, [1])).toEqual({ refused: 'UPLOAD_UNKNOWN' });
  expect(await store.readRange(key, 1, 3)).toEqual(body.subarray(1, 4));
  const head = ready(await store.head(key));
  expect(head).toMatchObject({ byteCount: 6 });
  const { tag } = head as { tag: string };
  const link = ready(await store.signRead(key, 60, undefined, 'attachment', tag));
  expect(link.method).toBe('GET');
  expect(link.url.startsWith(`${world.store.origin}/${BUCKET}/${key}?`)).toBe(true);
  expect(new Uint8Array(await (await sent('GET', link.url)).arrayBuffer())).toEqual(body);
  expect(await store.remove(key)).toBe(true);
  expect(world.store.objects.has(key)).toBe(false);
});

it('a file replaced after its scan by one of the same length gives no link; put back as it was, it does', async () => {
  const body = new Uint8Array(500).fill(1);
  const { key, tag } = await scanned(body);
  const store = storeOf();
  ready(await store.signRead(key, 60, undefined, 'attachment', tag));
  world.store.objects.set(key, new Uint8Array(500).fill(2));
  const before = world.store.seen.length;
  expect(await store.signRead(key, 60, undefined, 'attachment', tag)).toEqual({
    refused: 'OBJECT_CHANGED',
  });
  // The gate asked what is there now, once, and signed nothing.
  expect(world.store.seen.slice(before).map((seen) => seen.method)).toEqual(['HEAD']);
  const told = await world.ask('api', 'sign_read', {
    key,
    lifeSeconds: 60,
    disposition: 'attachment',
    tag,
  });
  expect(told.body).toEqual({ type: 'object_answer', answer: { changed: true } });
  world.store.objects.set(key, body);
  ready(await store.signRead(key, 60, undefined, 'attachment', tag));
});

it('a file gone from the store gives no link, and one the store will not speak of gives none either', async () => {
  const { key, tag } = await scanned(new Uint8Array(10).fill(3));
  const store = storeOf();
  world.store.answerNext((seen) => seen.method === 'HEAD', { status: 503 });
  expect(await store.signRead(key, 60, undefined, 'attachment', tag)).toEqual({
    refused: 'STORE_UNAVAILABLE',
  });
  world.store.objects.delete(key);
  expect(await store.signRead(key, 60, undefined, 'attachment', tag)).toEqual({
    refused: 'OBJECT_CHANGED',
  });
});

it('a gate set to a wrong bucket finds the store unavailable: no file is absent and none has changed', async () => {
  const wrong = await openGateWorld({ bucket: 'another-bucket' });
  try {
    const store = custodyObjectStore({ object: wrong.client }, 'media', business);
    const key = gateKey(business);
    expect(await store.head(key)).toEqual({ refused: 'STORE_UNAVAILABLE' });
    expect(await store.signRead(key, 60, undefined, 'attachment', 'abc-1')).toEqual({
      refused: 'STORE_UNAVAILABLE',
    });
  } finally {
    await wrong.close();
  }
});

it('the gate asks for an object as it is stored, never packed on the way', async () => {
  const { key } = await scanned(new Uint8Array(10).fill(9));
  const before = world.store.seen.length;
  await storeOf().head(key);
  const [head] = world.store.seen.slice(before);
  expect([head?.method, head?.headers['accept-encoding']]).toEqual(['HEAD', 'identity']);
});

it('a read the app forgets to tie to a tag is no link', async () => {
  const { key } = await scanned(new Uint8Array(10).fill(4));
  const before = world.store.seen.length;
  expect(await storeOf().signRead(key, 60, undefined, 'attachment')).toEqual({
    refused: 'STORE_UNAVAILABLE',
  });
  expect(world.store.seen.length).toBe(before);
});

it('a link opens its own object alone: another key, disposition or life breaks it, and its life ends', async () => {
  const mine = await scanned(new Uint8Array(20).fill(5));
  const other = await scanned(new Uint8Array(20).fill(6));
  const link = ready(await storeOf().signRead(mine.key, 60, undefined, 'attachment', mine.tag));
  expect((await sent('GET', link.url)).status).toBe(200);
  expect((await sent('GET', link.url.replace(mine.key, other.key))).status).toBe(403);
  expect((await sent('GET', link.url.replace('=attachment', '=inline'))).status).toBe(403);
  expect((await sent('GET', link.url.replace('Expires=60', 'Expires=3600'))).status).toBe(403);
  expect((await sent('PUT', link.url, new Uint8Array(1))).status).toBe(403);
  const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.parse(link.expiresAt) + 1);
  try {
    expect((await sent('GET', link.url)).status).toBe(403);
  } finally {
    clock.mockRestore();
  }
});

it("another business's key is refused before the gate is asked", async () => {
  const store = storeOf();
  const theirs = gateKey();
  world.store.objects.set(theirs, new Uint8Array(4));
  const before = world.asked();
  const calls = [
    store.open(theirs),
    store.signPart(theirs, 'up', 1, 300),
    store.listParts(theirs, 'up'),
    store.complete(theirs, 'up', [1]),
    store.abort(theirs, 'up'),
    store.remove(theirs),
    store.head(theirs),
    store.signRead(theirs, 60, undefined, 'attachment', 'abc-1'),
    store.readRange(theirs, 0, 1),
  ];
  expect(await Promise.all(calls)).toEqual(calls.map(() => ({ refused: 'STORE_UNAVAILABLE' })));
  expect(world.asked()).toBe(before);
  expect(world.store.objects.has(theirs)).toBe(true);
  expect(await store.readBack()).toEqual({ refused: 'STORE_UNAVAILABLE' });
});
