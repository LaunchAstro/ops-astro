// SPDX-License-Identifier: AGPL-3.0-only
//
// When custody says an object is absent (#4003). A HEAD's 404 has no body to
// say why, and a missing or misnamed bucket answers 404 as well, so the store
// is asked once more by a GET of the first byte: its `NoSuchKey` alone is
// absence. A wrong bucket, any other word, or no word is a fault, and the
// caller finds the store unavailable, never the file gone.

import { afterAll, beforeAll, expect, it } from 'vitest';
import { startCustody } from '../../packages/core-custody/src/custody.ts';
import { custodyObjectStore } from '../../packages/core-custody/src/index.ts';
import {
  errorDocument,
  openObjectWorld,
  storeEntry,
  uuidKey,
  within,
  type Hostile,
  type ObjectWorld,
  type Seen,
} from './object-store-fake.ts';

let world: ObjectWorld;
beforeAll(async () => {
  world = await openObjectWorld();
});
afterAll(async () => {
  await world?.close();
});

const isHead = (seen: Seen): boolean => seen.method === 'HEAD';
const isFirstByte = (seen: Seen): boolean =>
  seen.method === 'GET' && seen.headers['range'] === 'bytes=0-0';
const head = async (key: string) =>
  await world.custody.object('media_store', 'head', { key }, within(5_000));

it('an object the store has never held is absent, by its own word to a GET of the first byte', async () => {
  const before = world.seen.length;
  expect(await head(uuidKey())).toEqual({ kind: 'answer', answer: { absent: true } });
  expect(world.seen.slice(before).map((seen) => [seen.method, seen.headers['range']])).toEqual([
    ['HEAD', undefined],
    ['GET', 'bytes=0-0'],
  ]);
});

it('an object that is there is asked for once', async () => {
  const key = uuidKey();
  world.objects.set(key, new Uint8Array(3));
  const before = world.seen.length;
  expect(await head(key)).toMatchObject({ kind: 'answer', answer: { byteCount: 3 } });
  expect(world.seen.length).toBe(before + 1);
});

it('a wrong bucket is an unavailable store, never an absent file', async () => {
  const custody = await startCustody({
    credentialsFile: world.writeCredentials([
      { ...storeEntry('media_store', world.secret), bucket: 'another-bucket' },
    ]),
    destinations: [{ key: 'media_store', origin: world.origin, post: false }],
  });
  try {
    const key = uuidKey();
    expect(await custody.object('media_store', 'head', { key }, within(5_000))).toEqual({
      kind: 'fault',
      fault: 'status',
      sent: true,
    });
    const store = custodyObjectStore(custody, 'media_store', key.split('/')[0]!);
    expect(await store.head(key)).toEqual({ refused: 'STORE_UNAVAILABLE' });
  } finally {
    await custody.stop();
  }
});

it('both asks share the one deadline: the second gets what the first left, and no time of its own', async () => {
  const key = uuidKey();
  const slowly = (): void => {
    world.answerNext(isHead, { status: 404, delayMs: 300 });
    world.answerNext(isFirstByte, {
      status: 404,
      body: errorDocument('NoSuchKey'),
      delayMs: 300,
    });
  };
  slowly();
  expect(await head(key)).toEqual({ kind: 'answer', answer: { absent: true } });
  slowly();
  const started = Date.now();
  expect(await world.custody.object('media_store', 'head', { key }, within(450))).toEqual({
    kind: 'fault',
    fault: 'timeout',
    sent: true,
  });
  expect(Date.now() - started).toBeLessThan(1_000);
});

it("neither a byte of a file nor the store's own words come out of the second ask", async () => {
  const canary = 'a-byte-of-the-file';
  const outcomes = [];
  for (const answer of [
    { status: 206, headers: { etag: '"abc-1"', 'content-range': 'bytes 0-0/18' }, body: canary },
    { status: 200, headers: { etag: '"abc-1"' }, body: canary },
    { status: 404, body: canary },
    {
      status: 404,
      body: errorDocument('NoSuchBucket').replace('<Message>m', `<Message>${canary}`),
    },
    { status: 404, body: errorDocument(canary.replaceAll('-', '')) },
    { status: 404, body: errorDocument('NoSuchKey').replace('<Message>m', `<Message>${canary}`) },
    {
      status: 404,
      body: errorDocument('NoSuchKey').replace('<Message>m', `<Message>${world.secret}`),
    },
  ]) {
    world.answerNext(isHead, { status: 404 });
    world.answerNext(isFirstByte, answer);
    // oxlint-disable-next-line no-await-in-loop -- each answer alone
    outcomes.push(await head(uuidKey()));
  }
  const nothing = { kind: 'fault', fault: 'status', sent: true };
  const absent = { kind: 'answer', answer: { absent: true } };
  expect(outcomes).toEqual([...Array.from({ length: 5 }, () => nothing), absent, absent]);
  expect(world.custody.stderr()).toBe('');
});

it.each<[string, Hostile, string]>([
  ['no such bucket', { status: 404, body: errorDocument('NoSuchBucket') }, 'status'],
  ['no such upload', { status: 404, body: errorDocument('NoSuchUpload') }, 'status'],
  ['a 404 that says nothing', { status: 404 }, 'status'],
  ['a page that is no error document', { status: 404, body: '<html>Not found</html>' }, 'status'],
  ['no such key at another status', { status: 403, body: errorDocument('NoSuchKey') }, 'status'],
  ['the object after all', { status: 206, body: 'x' }, 'status'],
  ['a redirect', { status: 307, headers: { location: 'http://169.254.169.254/' } }, 'redirect'],
  ['more than a word', { status: 404, body: 'x'.repeat(70_000) }, 'too_large'],
])('the second ask answered with %s is a fault, not absence', async (_name, answer, fault) => {
  const key = uuidKey();
  world.answerNext(isFirstByte, answer);
  expect(await head(key)).toEqual({ kind: 'fault', fault, sent: true });
  expect(await head(key)).toEqual({ kind: 'answer', answer: { absent: true } });
});
