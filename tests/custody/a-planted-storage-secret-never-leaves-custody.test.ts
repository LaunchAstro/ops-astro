// SPDX-License-Identifier: AGPL-3.0-only
//
// A planted storage secret against custody's `object` message: a hostile
// store echoes it back in the few things custody passes on (an upload id, a
// bucket location, an object's bytes, an error document), and custody
// withholds each whole. An object holding the secret split across two
// ranges a caller could join has each range withheld, the secret spelled
// with some of its characters percent-escaped included, while a range clear
// of it reads as asked. The key pair carries no dispatch and is never described,
// and custody's own stderr never holds the secret.

import { afterAll, beforeAll, expect, it } from 'vitest';
import type { ObjectOutcome } from '../../packages/core-custody/src/custody.ts';
import {
  BUCKET,
  errorDocument,
  NAMESPACE,
  openObjectWorld,
  uuidKey,
  within,
  type ObjectWorld,
  type Seen,
} from './object-store-fake.ts';

/** Short enough to fit a location value, so the echo check, not the format, is what refuses it. */
const SECRET = 'planted-media-store-secret';

let world: ObjectWorld;
const outcomes: ObjectOutcome[] = [];

beforeAll(async () => {
  world = await openObjectWorld({ secret: SECRET });
});

afterAll(async () => {
  await world?.close();
});

const call = async (op: string, operands: Record<string, unknown> = {}): Promise<ObjectOutcome> => {
  const outcome = await world.custody.object('media_store', op, operands, within(5_000));
  outcomes.push(outcome);
  return outcome;
};

const WITHHELD = { kind: 'fault', fault: 'withheld', sent: true };
const isOpen = (seen: Seen): boolean => seen.method === 'POST' && seen.query === '?uploads=';
const initiated = (key: string, uploadId: string): string =>
  `<InitiateMultipartUploadResult xmlns="${NAMESPACE}"><Bucket>${BUCKET}</Bucket><Key>${key}</Key><UploadId>${uploadId}</UploadId></InitiateMultipartUploadResult>`;

it('an upload id that spells the secret, plainly or in base64, is withheld', async () => {
  const key = uuidKey();
  world.answerNext(isOpen, { status: 200, body: initiated(key, 'up_clean_id') });
  expect(await call('open', { key })).toEqual({
    kind: 'answer',
    answer: { uploadId: 'up_clean_id' },
  });
  for (const echoed of [SECRET, `up_${SECRET}`, Buffer.from(SECRET).toString('base64')]) {
    world.answerNext(isOpen, { status: 200, body: initiated(key, echoed) });
    // oxlint-disable-next-line no-await-in-loop -- one echo at a time
    expect(await call('open', { key })).toEqual(WITHHELD);
  }
});

it('a location that spells the secret is withheld', async () => {
  expect(await call('locate')).toEqual({
    kind: 'answer',
    answer: { location: 'oc', bucket: BUCKET },
  });
  world.location = SECRET;
  expect(await call('locate')).toEqual(WITHHELD);
  world.location = 'oc';
});

it('an object holding the secret is withheld by any range near it, split across two ranges included', async () => {
  const key = uuidKey();
  const opened = await call('open', { key });
  const uploadId = opened.kind === 'answer' ? String(opened.answer['uploadId']) : '';
  const signed = await call('sign_part', { key, uploadId, partNumber: 1, lifeSeconds: 60 });
  const body = Buffer.concat([
    Buffer.alloc(300, 0x41),
    Buffer.from(SECRET),
    Buffer.alloc(700, 0x42),
  ]);
  await world.sendSigned('PUT', signed.kind === 'answer' ? String(signed.answer['url']) : '', body);
  expect((await call('complete', { key, uploadId, parts: [1] })).kind).toBe('answer');
  const half = 300 + SECRET.length / 2;
  // Each range alone holds half the secret; joined, they hold all of it.
  expect(await call('range', { key, from: 0, length: half })).toEqual(WITHHELD);
  expect(await call('range', { key, from: half, length: 100 })).toEqual(WITHHELD);
  expect(await call('range', { key, from: 290, length: 4 })).toEqual(WITHHELD);
  const clear = await call('range', { key, from: 800, length: 50 });
  expect(clear.kind === 'answer' && Buffer.from(String(clear.answer['bytes']), 'base64')).toEqual(
    Buffer.alloc(50, 0x42),
  );
});

const percent = (text: string): string =>
  [...Buffer.from(text)].map((byte) => `%${byte.toString(16).toUpperCase()}`).join('');

it.each([
  ['its last character escaped', `${SECRET.slice(0, -1)}${percent(SECRET.slice(-1))}`],
  ['its first character escaped', `${percent(SECRET.slice(0, 1))}${SECRET.slice(1)}`],
  [
    'one character escaped in lower case',
    `${SECRET.slice(0, 10)}${percent(SECRET.slice(10, 11)).toLowerCase()}${SECRET.slice(11)}`,
  ],
  ['its base64 escaped whole', percent(Buffer.from(SECRET).toString('base64'))],
])('the secret spelled with %s is withheld by every range that touches it', async (_, spelled) => {
  const key = uuidKey();
  const at = 300;
  const body = [Buffer.alloc(at, 0x41), Buffer.from(spelled), Buffer.alloc(700, 0x42)];
  world.objects.set(key, new Uint8Array(Buffer.concat(body)));
  // A short range at each end and one between: joined and decoded, they would spell the secret.
  const end = Math.min(20, Math.floor(spelled.length / 3));
  const cuts = [at, at + end, at + spelled.length - end, at + spelled.length];
  for (const [from = 0, to = 0] of cuts.slice(1).map((cut, i) => [cuts[i], cut])) {
    // oxlint-disable-next-line no-await-in-loop -- one range at a time
    expect(await call('range', { key, from, length: to - from })).toEqual(WITHHELD);
  }
});

it('an error document holding the secret passes nothing of it on', async () => {
  const key = uuidKey();
  world.answerNext(isOpen, {
    status: 403,
    body: errorDocument('AccessDenied').replace(
      '<Message>m</Message>',
      `<Message>${SECRET}</Message>`,
    ),
  });
  expect(await call('open', { key })).toEqual({ kind: 'fault', fault: 'status', sent: true });
});

it('the key pair carries no dispatch and is never described', async () => {
  const dispatched = await world.custody.dispatch('media_store', {
    destination: 'media_store',
    path: `/${BUCKET}`,
    // A GET: the destination's bare shape refuses a POST anyway, so this reaches the credential's own bar.
    method: 'GET',
    body: '',
    timeoutMs: 2_000,
    maxResponseBytes: 1_024,
  });
  expect(dispatched).toEqual({
    kind: 'refused',
    started: false,
    code: 'CUSTODY_CREDENTIAL_UNKNOWN',
  });
  expect(await world.custody.describe('media_store', 'media_store')).toBeNull();
});

it('no answer, fault or line of custody stderr holds the secret', () => {
  expect(outcomes.length).toBeGreaterThan(8);
  expect(JSON.stringify(outcomes)).not.toContain(SECRET);
  expect(JSON.stringify(outcomes)).not.toContain(Buffer.from(SECRET).toString('base64'));
  expect(world.custody.stderr()).not.toContain(SECRET);
});
