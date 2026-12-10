// SPDX-License-Identifier: AGPL-3.0-only
//
// What a caller may name in an `object` call, through custody's real process:
// each operation's own operands and nothing else. A call naming an origin, a
// bucket, a method, a header, a query or a URL, or an operand out of its
// bounds, is refused before anything is signed, and the store sees nothing;
// the same call well formed is answered, a range ending at the largest safe
// offset included. Only a `sigv4` credential carries an
// `object` call. And custody refuses to start with a media store key pair
// bound to a destination a dispatch could reach, or reached over plain HTTP
// off this machine.

import { afterAll, beforeAll, expect, it } from 'vitest';
import { startCustody } from '../../packages/core-custody/src/custody.ts';
import type { Destination } from '../../packages/core-custody/src/egress.ts';
import { rangeMargin } from '../../packages/core-custody/src/redaction.ts';
import {
  openObjectWorld,
  storeEntry,
  uuidKey,
  within,
  type ObjectWorld,
} from './object-store-fake.ts';

let world: ObjectWorld;
let key: string;
let uploadId: string;

beforeAll(async () => {
  world = await openObjectWorld();
  key = uuidKey();
  const opened = await world.custody.object('media_store', 'open', { key }, within(5_000));
  uploadId = opened.kind === 'answer' ? String(opened.answer['uploadId']) : '';
});

afterAll(async () => {
  await world?.close();
});

const MALFORMED = { kind: 'refused', code: 'CUSTODY_REQUEST_MALFORMED' };

/** The well-formed call is answered; each variant of it is refused and sends nothing. */
async function onlyWellFormed(
  op: string,
  good: Record<string, unknown>,
  variants: readonly Record<string, unknown>[],
): Promise<void> {
  expect((await world.custody.object('media_store', op, good, within(5_000))).kind).toBe('answer');
  const before = world.seen.length;
  for (const variant of variants) {
    // oxlint-disable-next-line no-await-in-loop -- each refusal alone
    expect(await world.custody.object('media_store', op, variant, within(5_000))).toEqual(
      MALFORMED,
    );
  }
  expect(world.seen.length).toBe(before);
}

it('a call naming anything beside its operands is refused before anything is signed', async () => {
  const good = { key };
  await onlyWellFormed(
    'head',
    good,
    ['origin', 'destination', 'bucket', 'method', 'headers', 'query', 'url', 'path', 'body'].map(
      (name) =>
        Object.fromEntries([
          ...Object.entries(good),
          [name, name === 'origin' ? 'http://169.254.169.254' : 'x'],
        ]),
    ),
  );
  await onlyWellFormed('locate', {}, [{ key }, { bucket: 'other' }]);
});

it('a key that is not four lower-case ids is refused', async () => {
  const [a = '', b = '', c = '', d = ''] = key.split('/');
  await onlyWellFormed('head', { key }, [
    { key: `${a}/${b}/${c}` },
    { key: `${key}/${d}` },
    { key: key.toUpperCase() },
    { key: `../${b}/${c}/${d}` },
    { key: `${a}%2F${b}/${c}/${d}` },
    { key: `${a}/${b}/${c}/${d}?uploads=` },
    { key: ` ${key}` },
    { key: 1 },
    {},
  ]);
});

it('upload ids, part numbers, lives, part lists and ranges out of bounds are refused', async () => {
  await onlyWellFormed('list', { key, uploadId }, [
    { key, uploadId: '' },
    { key, uploadId: 'a&max-parts=1' },
    { key, uploadId: 'x'.repeat(513) },
  ]);
  await onlyWellFormed('sign_part', { key, uploadId, partNumber: 1, lifeSeconds: 60 }, [
    { key, uploadId, partNumber: 0, lifeSeconds: 60 },
    { key, uploadId, partNumber: 10_001, lifeSeconds: 60 },
    { key, uploadId, partNumber: 1.5, lifeSeconds: 60 },
    { key, uploadId, partNumber: '1', lifeSeconds: 60 },
    { key, uploadId, partNumber: 1, lifeSeconds: 0 },
    { key, uploadId, partNumber: 1, lifeSeconds: 3_601 },
  ]);
  await onlyWellFormed('sign_read', { key, lifeSeconds: 3_600 }, [{ key, lifeSeconds: -1 }]);
  await onlyWellFormed('abort', { key, uploadId: 'up_none' }, [{ key, uploadId, parts: [1] }]);
  const head = { key: uuidKey() };
  expect((await world.custody.object('media_store', 'head', head, within(5_000))).kind).toBe(
    'answer',
  );
  const before = world.seen.length;
  for (const parts of [[], [2, 1], [1, 1], Array.from({ length: 1_001 }, (_, at) => at + 1), [0]]) {
    // oxlint-disable-next-line no-await-in-loop -- each refusal alone
    const outcome = await world.custody.object(
      'media_store',
      'complete',
      { key, uploadId, parts },
      within(5_000),
    );
    expect(outcome).toEqual(MALFORMED);
  }
  for (const [from, length] of [
    [-1, 10],
    [0, 0],
    [0, 1024 * 1024 + 1],
    [Number.MAX_SAFE_INTEGER, 2],
    [Number.MAX_SAFE_INTEGER - 1024 * 1024 + 2, 1024 * 1024],
    [0.5, 10],
  ]) {
    // oxlint-disable-next-line no-await-in-loop -- each refusal alone
    const outcome = await world.custody.object(
      'media_store',
      'range',
      { key, from, length },
      within(5_000),
    );
    expect(outcome).toEqual(MALFORMED);
  }
  expect(world.seen.length).toBe(before);
});

it('a range whose last byte is the largest safe offset is read as asked', async () => {
  const from = Number.MAX_SAFE_INTEGER - 1024 * 1024;
  const margin = rangeMargin({ scheme: 'sigv4', value: world.secret });
  // The store's object ends at the asked byte, so its answer stops there.
  world.answerNext((seen) => seen.headers['range'] === `bytes=${from - margin}-${from + margin}`, {
    status: 206,
    headers: { 'content-range': `bytes ${from - margin}-${from}/${from + 1}` },
    body: Buffer.alloc(margin + 1, 0x41),
  });
  expect(
    await world.custody.object('media_store', 'range', { key, from, length: 1 }, within(5_000)),
  ).toEqual({ kind: 'answer', answer: { bytes: 'QQ==' } });
});

const storeEntryOf = (destination: string): Record<string, unknown> =>
  storeEntry(destination, 'a-test-secret-half-0001');

it('only a media store key pair carries an object call', async () => {
  const custody = await startCustody({
    credentialsFile: world.writeCredentials([
      storeEntryOf('media_store'),
      {
        ref: 'api_key',
        kind: 'api_key',
        account: 'a',
        destination: 'other',
        header: 'authorization',
        value: 'an-api-key-0001',
      },
    ]),
    destinations: [
      { key: 'media_store', origin: world.origin, post: false },
      { key: 'other', origin: world.origin },
    ],
  });
  try {
    expect(await custody.object('api_key', 'head', { key }, within(5_000))).toEqual({
      kind: 'refused',
      code: 'CUSTODY_CREDENTIAL_UNKNOWN',
    });
    // Carried, not refused: the store answers 403, as this entry's secret half is not the store's.
    expect(await custody.object('media_store', 'head', { key }, within(5_000))).toEqual({
      kind: 'fault',
      fault: 'status',
      sent: true,
    });
  } finally {
    await custody.stop();
  }
});

it.each<[string, Destination]>([
  ['a destination that takes a POST', { key: 'media_store', origin: 'http://127.0.0.1:9' }],
  [
    'a destination with a route',
    {
      key: 'media_store',
      origin: 'http://127.0.0.1:9',
      post: false,
      routes: [{ method: 'GET', path: '/x' }],
    },
  ],
  [
    'a destination with headers',
    { key: 'media_store', origin: 'http://127.0.0.1:9', post: false, headers: { 'x-a': 'b' } },
  ],
  [
    'plain HTTP off this machine',
    { key: 'media_store', origin: 'http://media.example.com', post: false },
  ],
  ['no destination at all', { key: 'elsewhere', origin: 'https://media.example.com', post: false }],
])(
  'custody refuses to start with a media store key pair bound to %s',
  async (_name, destination) => {
    const started = startCustody({
      credentialsFile: world.writeCredentials([storeEntryOf('media_store')]),
      destinations: [destination],
    });
    await expect(started).rejects.toThrow(/custody did not start/u);
  },
);

it('a media store key pair bound to a bare HTTPS origin starts', async () => {
  const custody = await startCustody({
    credentialsFile: world.writeCredentials([storeEntryOf('media_store')]),
    destinations: [{ key: 'media_store', origin: 'https://media.example.com', post: false }],
  });
  await custody.stop();
});
