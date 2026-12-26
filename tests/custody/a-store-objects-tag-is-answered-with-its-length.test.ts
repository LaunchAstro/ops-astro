// SPDX-License-Identifier: AGPL-3.0-only
//
// An object's tag, the store's own ETag, through custody's real process: a
// `head` answers it beside the length, it is the one a signed GET of the same
// object carries, and it changes when the object is replaced by another of
// the same length. A `head` whose tag is missing, weak or out of its form is
// no answer at all, so nothing is ever judged by half a tag, and a tag that
// spells the store's secret is withheld. The caller's side carries it: the
// adapter's `head`, and `signRead`'s expected tag, whose `changed` answer is
// a refusal of its own and never a link.

import { afterAll, beforeAll, expect, it } from 'vitest';
import type { ObjectOutcome } from '../../packages/core-custody/src/custody.ts';
import { custodyObjectStore, storeTag } from '../../packages/core-custody/src/index.ts';
import { commandMediaStore, DATABASE_STORAGE } from '../../packages/core-records/src/index.ts';
import {
  openObjectWorld,
  uuidKey,
  within,
  type ObjectWorld,
  type Seen,
} from './object-store-fake.ts';

/** In a tag's own form, so the echo check, not the form, is what refuses it. */
const SECRET = 'planted-media-store-secret';

let world: ObjectWorld;
beforeAll(async () => {
  world = await openObjectWorld({ secret: SECRET });
});
afterAll(async () => {
  await world?.close();
});

const head = async (key: string): Promise<ObjectOutcome> =>
  await world.custody.object('media_store', 'head', { key }, within(5_000));
const isHead = (seen: Seen): boolean => seen.method === 'HEAD';

const planted = (fill: number): string => {
  const key = uuidKey();
  world.objects.set(key, new Uint8Array(64).fill(fill));
  return key;
};

it('a head answers the length and the tag, and a signed read of the object carries the same tag', async () => {
  const key = planted(1);
  const answer = await head(key);
  expect(answer).toEqual({
    kind: 'answer',
    answer: { byteCount: 64, tag: expect.stringMatching(/^[0-9a-f]{32}-1$/u) as string },
  });
  const signed = await world.custody.object(
    'media_store',
    'sign_read',
    { key, lifeSeconds: 60 },
    within(5_000),
  );
  const read = await fetch(signed.kind === 'answer' ? String(signed.answer['url']) : '');
  await read.arrayBuffer();
  expect(answer.kind === 'answer' && answer.answer['tag']).toBe(
    storeTag(read.headers.get('etag') ?? undefined),
  );
});

it('an object replaced by another of the same length has another tag; an absent one has none', async () => {
  const key = planted(1);
  const before = await head(key);
  world.objects.set(key, new Uint8Array(64).fill(2));
  const after = await head(key);
  expect(after).toMatchObject({ kind: 'answer', answer: { byteCount: 64 } });
  expect(after).not.toEqual(before);
  expect(await head(uuidKey())).toEqual({ kind: 'answer', answer: { absent: true } });
});

it.each([
  ['no tag', {}],
  ['a weak tag', { etag: 'W/"abc-1"' }],
  ['a tag without quotes', { etag: 'abc-1' }],
  ['an empty tag', { etag: '""' }],
  ['a tag with other characters', { etag: '"abc 1"' }],
  ['a tag too long', { etag: `"${'a'.repeat(129)}"` }],
  ['two tags', { etag: '"abc-1", "abc-2"' }],
])('a head answered with %s is malformed', async (_name, tag: Record<string, string>) => {
  const key = planted(3);
  world.answerNext(isHead, { status: 200, headers: { 'content-length': '64', ...tag } });
  expect(await head(key)).toEqual({ kind: 'fault', fault: 'malformed', sent: true });
  expect((await head(key)).kind).toBe('answer');
});

it('a tag that spells the secret is withheld', async () => {
  const key = planted(4);
  world.answerNext(isHead, {
    status: 200,
    headers: { 'content-length': '64', etag: `"${SECRET}"` },
  });
  expect(await head(key)).toEqual({ kind: 'fault', fault: 'withheld', sent: true });
});

it("the scanner's rule reads one strong quoted tag and nothing else", () => {
  expect(storeTag('"abc-1"')).toBe('abc-1');
  for (const other of [undefined, '', 'abc-1', 'W/"abc-1"', '""', '"a"b"', '"a", "b"', '"é"'])
    expect(storeTag(other)).toBeUndefined();
});

/** The adapter over a custody that answers `answer` and keeps what it was asked. */
function answering(key: string, answer: ObjectOutcome) {
  const asked: { op: string; operands: Readonly<Record<string, unknown>> }[] = [];
  const object = async (_ref: string, op: string, operands: Readonly<Record<string, unknown>>) => {
    asked.push({ op, operands });
    return await Promise.resolve(answer);
  };
  const store = commandMediaStore(custodyObjectStore({ object }, 'media', key.split('/')[0]!));
  return { store, asked };
}

it('a read signed for an expected tag asks for that tag, and a changed object is no link', async () => {
  const key = uuidKey();
  const link = { url: 'https://store.example/b/k', expiresAt: '2026-12-26T00:01:00.000Z' };
  const same = answering(key, { kind: 'answer', answer: link });
  expect(await same.store.signRead(key, 60, undefined, 'attachment', 'abc-1')).toEqual({
    ...link,
    method: 'GET',
  });
  expect(same.asked).toEqual([
    {
      op: 'sign_read',
      operands: { key, lifeSeconds: 60, disposition: 'attachment', tag: 'abc-1' },
    },
  ]);
  const other = answering(key, { kind: 'answer', answer: { changed: true } });
  expect(await other.store.signRead(key, 60, undefined, 'attachment', 'abc-1')).toEqual({
    refused: 'OBJECT_CHANGED',
  });
  const both = answering(key, { kind: 'answer', answer: { ...link, changed: true } });
  expect(await both.store.signRead(key, 60, undefined, 'attachment', 'abc-1')).toEqual({
    refused: 'STORE_UNAVAILABLE',
  });
});

it('the adapter reads a head: a length with its tag, the store saying none, or unavailable', async () => {
  const key = planted(5);
  const store = commandMediaStore(
    custodyObjectStore(world.custody, 'media_store', key.split('/')[0]!),
  );
  expect(await store.head(key)).toEqual({
    byteCount: 64,
    tag: expect.stringMatching(/^[0-9a-f]{32}-1$/u) as string,
  });
  world.objects.delete(key);
  expect(await store.head(key)).toEqual({ absent: true });
  for (const answer of [{}, { byteCount: 64 }, { byteCount: 64, tag: 'a b' }, { absent: false }]) {
    // oxlint-disable-next-line no-await-in-loop -- each answer alone
    expect(await answering(key, { kind: 'answer', answer }).store.head(key)).toEqual({
      refused: 'STORE_UNAVAILABLE',
    });
  }
  const elsewhere = answering(key, { kind: 'answer', answer: { absent: true } });
  expect(await elsewhere.store.head(uuidKey())).toEqual({ refused: 'STORE_UNAVAILABLE' });
  expect(elsewhere.asked).toEqual([]);
  expect(await DATABASE_STORAGE.head(key)).toEqual({ refused: 'TRANSFERS_UNSUPPORTED' });
});
