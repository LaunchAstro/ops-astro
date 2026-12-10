// SPDX-License-Identifier: AGPL-3.0-only
//
// A hostile media store against custody's `object` message, through
// custody's real process. Each case first makes the same call honestly and
// sees it answered (the working control), then has the store answer that
// call once with something hostile, and sees the request reach the store and
// custody refuse the answer by its fault's name: a redirect not followed, an
// oversized body cut, a document outside its call's schema, a success status
// carrying an error, a truncated parts list, a range of other bytes than
// asked, and an answer past the deadline. No hostile answer is ever passed on.

import { afterAll, beforeAll, expect, it } from 'vitest';
import type { ObjectOutcome } from '../../packages/core-custody/src/custody.ts';
import {
  BUCKET,
  errorDocument,
  NAMESPACE,
  openObjectWorld,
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

const call = async (
  op: string,
  operands: Record<string, unknown> = {},
  ms = 5_000,
): Promise<ObjectOutcome> => await world.custody.object('media_store', op, operands, within(ms));

const initiated = (key: string, inner?: string): string =>
  `<?xml version="1.0" encoding="UTF-8"?><InitiateMultipartUploadResult xmlns="${NAMESPACE}">${
    inner ?? `<Bucket>${BUCKET}</Bucket><Key>${key}</Key><UploadId>up_hostile</UploadId>`
  }</InitiateMultipartUploadResult>`;

/** A completed object of `length` bytes and an open upload with one part, for the calls that need them. */
async function stored(length = 64): Promise<{ key: string; uploadId: string }> {
  const key = uuidKey();
  const opened = await call('open', { key });
  const uploadId = opened.kind === 'answer' ? String(opened.answer['uploadId']) : '';
  const signed = await call('sign_part', { key, uploadId, partNumber: 1, lifeSeconds: 60 });
  const url = signed.kind === 'answer' ? String(signed.answer['url']) : '';
  await world.sendSigned('PUT', url, new Uint8Array(length).fill(0xc3));
  return { key, uploadId };
}

/** The control answers, then the same call meets `answer` once and is refused as `fault`. */
async function refusedOnce(
  op: string,
  operands: Record<string, unknown>,
  when: (seen: Seen) => boolean,
  answer: Hostile,
  fault: string,
): Promise<void> {
  expect((await call(op, operands)).kind).toBe('answer');
  const before = world.seen.length;
  world.answerNext(when, answer);
  expect(await call(op, operands)).toEqual({ kind: 'fault', fault, sent: true });
  expect(world.seen.slice(before).some((seen) => when(seen))).toBe(true);
}

const isOpen = (seen: Seen): boolean => seen.method === 'POST' && seen.query === '?uploads=';
const isHead = (seen: Seen): boolean => seen.method === 'HEAD';
const isList = (seen: Seen): boolean => seen.method === 'GET' && seen.query.includes('max-parts');
const isComplete = (seen: Seen): boolean =>
  seen.method === 'POST' && seen.query.startsWith('?uploadId');
const isAbort = (seen: Seen): boolean =>
  seen.method === 'DELETE' && seen.query.startsWith('?uploadId');
const isRange = (seen: Seen): boolean =>
  seen.method === 'GET' && seen.headers['range'] !== undefined;

it('a redirect is answered as a fault and never followed', async () => {
  const { key } = await stored();
  const control = await call('open', { key });
  expect(control.kind).toBe('answer');
  const before = world.seen.length;
  world.answerNext(isOpen, {
    status: 307,
    headers: { location: 'http://169.254.169.254/latest/meta-data' },
  });
  expect(await call('open', { key })).toEqual({ kind: 'fault', fault: 'redirect', sent: true });
  expect(world.seen.length).toBe(before + 1);
});

it('an oversized answer is cut at its limit', async () => {
  const { key, uploadId } = await stored();
  await refusedOnce(
    'list',
    { key, uploadId },
    isList,
    { status: 200, body: 'x'.repeat(300 * 1024) },
    'too_large',
  );
});

it.each([
  ['an unclosed document', (key: string) => initiated(key).slice(0, -10)],
  [
    'a DTD declaring an entity',
    (key: string) => `<!DOCTYPE x [<!ENTITY e "up">]>${initiated(key)}`,
  ],
  [
    'CDATA',
    (key: string) =>
      initiated(
        key,
        `<Bucket>${BUCKET}</Bucket><Key>${key}</Key><UploadId><![CDATA[up]]></UploadId>`,
      ),
  ],
  ['a comment', (key: string) => initiated(key).replace('<Bucket>', '<!-- c --><Bucket>')],
  ['an unknown entity', (key: string) => initiated(key).replace('up_hostile', 'up&nbsp;x')],
  [
    'a field repeated',
    (key: string) =>
      initiated(
        key,
        `<Bucket>${BUCKET}</Bucket><Key>${key}</Key><UploadId>a</UploadId><UploadId>b</UploadId>`,
      ),
  ],
  [
    'a field the schema does not name',
    (key: string) =>
      initiated(
        key,
        `<Bucket>${BUCKET}</Bucket><Key>${key}</Key><UploadId>a</UploadId><Origin>x</Origin>`,
      ),
  ],
  [
    'another attribute',
    (key: string) =>
      initiated(key).replace(`xmlns="${NAMESPACE}"`, `xmlns="${NAMESPACE}" bucket="x"`),
  ],
  ['a prefixed name', (key: string) => initiated(key).replaceAll('UploadId>', 's3:UploadId>')],
  [
    'a second document after the root',
    (key: string) => `${initiated(key)}<InitiateMultipartUploadResult/>`,
  ],
  [
    'another bucket',
    (key: string) =>
      initiated(key, `<Bucket>other-bucket</Bucket><Key>${key}</Key><UploadId>a</UploadId>`),
  ],
  [
    'another key',
    (key: string) =>
      initiated(key, `<Bucket>${BUCKET}</Bucket><Key>${uuidKey()}</Key><UploadId>a</UploadId>`),
  ],
  [
    'text beside fields',
    (key: string) =>
      initiated(key, `x<Bucket>${BUCKET}</Bucket><Key>${key}</Key><UploadId>a</UploadId>`),
  ],
  [
    'bytes that are not UTF-8',
    (key: string) => {
      const [before = '', after = ''] = initiated(key).split('up_hostile');
      return Buffer.concat([
        Buffer.from(`${before}up_`),
        Buffer.from([0xff, 0xfe]),
        Buffer.from(after),
      ]);
    },
  ],
])(
  'an open answered with %s is malformed',
  async (_name, body: (key: string) => string | Uint8Array) => {
    const key = uuidKey();
    await refusedOnce('open', { key }, isOpen, { status: 200, body: body(key) }, 'malformed');
  },
);

it('an error document at a success status is no success, and an error other than no-such-upload is no absence', async () => {
  const { key, uploadId } = await stored();
  world.answerNext(isComplete, { status: 200, body: errorDocument('InternalError') });
  expect(await call('complete', { key, uploadId, parts: [1] })).toEqual({
    kind: 'fault',
    fault: 'status',
    sent: true,
  });
  world.answerNext(isAbort, { status: 404, body: errorDocument('NoSuchKey') });
  expect(await call('abort', { key, uploadId })).toEqual({
    kind: 'fault',
    fault: 'status',
    sent: true,
  });
  world.answerNext(isAbort, { status: 404 });
  expect(await call('abort', { key, uploadId })).toEqual({
    kind: 'fault',
    fault: 'status',
    sent: true,
  });
  expect(await call('complete', { key, uploadId, parts: [1] })).toEqual({
    kind: 'answer',
    answer: { completed: true },
  });
});

it('a truncated parts list is refused, never completed as if whole', async () => {
  const { key, uploadId } = await stored();
  const truncated = `<?xml version="1.0" encoding="UTF-8"?><ListPartsResult xmlns="${NAMESPACE}"><Bucket>${BUCKET}</Bucket><Key>${key}</Key><UploadId>${uploadId}</UploadId><IsTruncated>true</IsTruncated><Part><PartNumber>1</PartNumber><ETag>"a"</ETag><Size>64</Size></Part></ListPartsResult>`;
  await refusedOnce(
    'list',
    { key, uploadId },
    isList,
    { status: 200, body: truncated },
    'malformed',
  );
  world.answerNext(isList, { status: 200, body: truncated });
  expect(await call('complete', { key, uploadId, parts: [1] })).toEqual({
    kind: 'fault',
    fault: 'malformed',
    sent: true,
  });
});

it('a part the fresh list lacks is never completed', async () => {
  const { key, uploadId } = await stored();
  const before = world.seen.length;
  expect(await call('complete', { key, uploadId, parts: [1, 2] })).toEqual({
    kind: 'fault',
    fault: 'malformed',
    sent: true,
  });
  expect(world.seen.slice(before).map((seen) => seen.method)).toEqual(['GET']);
});

it('a full list of 320 parts, as a 20 GiB video in 64 MiB parts makes, is read within its limit', async () => {
  const { key, uploadId } = await stored();
  const parts = Array.from(
    { length: 320 },
    (_, at) =>
      `<Part><PartNumber>${at + 1}</PartNumber><LastModified>2026-12-10T00:00:00.000Z</LastModified><ETag>"0123456789abcdef0123456789abcdef"</ETag><Size>67108864</Size></Part>`,
  ).join('');
  world.answerNext(isList, {
    status: 200,
    body: `<?xml version="1.0" encoding="UTF-8"?><ListPartsResult xmlns="${NAMESPACE}"><Bucket>${BUCKET}</Bucket><Key>${key}</Key><UploadId>${uploadId}</UploadId><IsTruncated>false</IsTruncated>${parts}</ListPartsResult>`,
  });
  const listed = await call('list', { key, uploadId });
  expect(listed.kind === 'answer' ? listed.answer['parts'] : []).toHaveLength(320);
});

it.each([
  ['a whole-object answer to a range', { status: 200, body: new Uint8Array(64) }, 'status'],
  [
    'a range starting elsewhere',
    { status: 206, headers: { 'content-range': 'bytes 1-10/64' }, body: new Uint8Array(10) },
    'malformed',
  ],
  [
    'a range shorter than its header',
    { status: 206, headers: { 'content-range': 'bytes 0-63/64' }, body: new Uint8Array(63) },
    'malformed',
  ],
  ['a range with no content range', { status: 206, body: new Uint8Array(64) }, 'malformed'],
])('%s is refused', async (_name, answer, fault) => {
  const { key, uploadId } = await stored();
  await call('complete', { key, uploadId, parts: [1] });
  await refusedOnce('range', { key, from: 0, length: 16 }, isRange, answer as Hostile, fault);
});

it('an answer slower than the deadline is cut at the deadline, sent and unknown', async () => {
  const { key } = await stored();
  expect((await call('head', { key })).kind).toBe('answer');
  world.answerNext(isHead, { status: 200, headers: { 'content-length': '1' }, delayMs: 4_000 });
  const started = Date.now();
  expect(await call('head', { key }, 400)).toEqual({ kind: 'fault', fault: 'timeout', sent: true });
  expect(Date.now() - started).toBeLessThan(1_500);
});
