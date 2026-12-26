// SPDX-License-Identifier: AGPL-3.0-only
//
// Each media store call's answer, read by its own reader: what S3 answers on
// success reads to the few fields the call keeps, the store's word that it
// holds no such upload (or lifecycle) reads as that and nothing else does,
// and anything else is no success: another status, an error document at a
// success status, a partial or disordered parts list, a body where none is
// due, a length that is not one, a location outside its form. A lifecycle
// counts only an enabled rule that covers the whole bucket.

import { expect, it } from 'vitest';
import {
  abortDays,
  abortedUpload,
  bucketLocation,
  completedUpload,
  headObject,
  listedParts,
  removedObject,
  type StoreAnswer,
} from '../../packages/core-custody/src/object-answers.ts';

const NAMESPACE = 'http://s3.amazonaws.com/doc/2006-03-01/';
const BUCKET = 'review-media';
const KEY = 'a/b/c/d';
const UPLOAD = { bucket: BUCKET, key: KEY, uploadId: 'up_one' };

const answer = (status: number, body = '', contentLength?: string): StoreAnswer => ({
  status,
  contentLength,
  contentRange: undefined,
  etag: '"tag-1"',
  bytes: new TextEncoder().encode(body),
});
const document = (root: string, inner: string): string =>
  `<?xml version="1.0" encoding="UTF-8"?><${root} xmlns="${NAMESPACE}">${inner}</${root}>`;
const error = (code: string): string => `<Error><Code>${code}</Code><Message>m</Message></Error>`;

const part = (number: number, size: number | string = 64): string =>
  `<Part><PartNumber>${number}</PartNumber><LastModified>2026-12-10T00:00:00.000Z</LastModified><ETag>"e${number}"</ETag><Size>${size}</Size></Part>`;
const listed = (parts: string, truncated = 'false', uploadId = 'up_one'): StoreAnswer =>
  answer(
    200,
    document(
      'ListPartsResult',
      `<Bucket>${BUCKET}</Bucket><Key>${KEY}</Key><UploadId>${uploadId}</UploadId><IsTruncated>${truncated}</IsTruncated>${parts}`,
    ),
  );

it('a whole parts list reads in number order with each ETag kept for the completion', () => {
  expect(listedParts(listed(`${part(1, 700)}${part(2, 300)}`), UPLOAD)).toEqual({
    value: [
      { partNumber: 1, byteCount: 700, etag: '"e1"' },
      { partNumber: 2, byteCount: 300, etag: '"e2"' },
    ],
  });
  expect(listedParts(listed(''), UPLOAD)).toEqual({ value: [] });
  expect(listedParts(answer(404, error('NoSuchUpload')), UPLOAD)).toBe('unknown');
});

it('a partial, disordered, foreign or failed parts list is no success', () => {
  expect(listedParts(listed(part(1), 'true'), UPLOAD)).toBe('malformed');
  expect(listedParts(listed(`${part(2)}${part(1)}`), UPLOAD)).toBe('malformed');
  expect(listedParts(listed(`${part(1)}${part(1)}`), UPLOAD)).toBe('malformed');
  expect(listedParts(listed(part(1), 'false', 'up_other'), UPLOAD)).toBe('malformed');
  expect(listedParts(listed(part(1, '99999999999999999')), UPLOAD)).toBe('malformed');
  expect(listedParts(listed(part(10_001)), UPLOAD)).toBe('malformed');
  expect(listedParts(answer(404, error('NoSuchKey')), UPLOAD)).toBe('status');
  expect(listedParts(answer(404), UPLOAD)).toBe('status');
  expect(listedParts(answer(500, error('NoSuchUpload')), UPLOAD)).toBe('status');
});

it('a completion is done only by its own document for this bucket and key', () => {
  const done = (bucket = BUCKET): string =>
    document(
      'CompleteMultipartUploadResult',
      `<Bucket>${bucket}</Bucket><Key>${KEY}</Key><ETag>"done-2"</ETag>`,
    );
  expect(completedUpload(answer(200, done()), BUCKET, KEY)).toEqual({ value: true });
  expect(completedUpload(answer(200, error('InternalError')), BUCKET, KEY)).toBe('status');
  expect(completedUpload(answer(200, done('other-bucket')), BUCKET, KEY)).toBe('malformed');
  expect(completedUpload(answer(404, error('NoSuchUpload')), BUCKET, KEY)).toBe('unknown');
  expect(completedUpload(answer(400, error('InvalidPart')), BUCKET, KEY)).toBe('status');
});

it('an abort and a removal are done only with no body', () => {
  expect(abortedUpload(answer(204))).toEqual({ value: true });
  expect(abortedUpload(answer(204, 'x'))).toBe('malformed');
  expect(abortedUpload(answer(200))).toBe('status');
  expect(abortedUpload(answer(404, error('NoSuchUpload')))).toBe('unknown');
  expect(abortedUpload(answer(404, error('NoSuchKey')))).toBe('status');
  expect(removedObject(answer(204))).toEqual({ value: true });
  expect(removedObject(answer(200))).toEqual({ value: true });
  expect(removedObject(answer(200, 'x'))).toBe('malformed');
  expect(removedObject(answer(403, error('AccessDenied')))).toBe('status');
});

it("a HEAD reads the object's length and tag, its absence, or no success", () => {
  expect(headObject(answer(200, '', '1000'))).toEqual({
    value: { byteCount: 1_000, tag: 'tag-1' },
  });
  expect(headObject(answer(200, '', '0'))).toEqual({ value: { byteCount: 0, tag: 'tag-1' } });
  expect(headObject(answer(404))).toBe('unknown');
  for (const length of [undefined, '', '-1', '01', '1e3', '99999999999999999']) {
    expect(headObject(answer(200, '', length))).toBe('malformed');
  }
  expect(headObject({ ...answer(200, '', '10'), etag: undefined })).toBe('malformed');
  expect(headObject(answer(403, '', '10'))).toBe('status');
});

it("the bucket's location is one short name or none", () => {
  const located = (text: string): StoreAnswer => answer(200, document('LocationConstraint', text));
  expect(bucketLocation(located('oc'))).toEqual({ value: 'oc' });
  expect(bucketLocation(located(''))).toEqual({ value: '' });
  expect(bucketLocation(located('o c'))).toBe('malformed');
  expect(bucketLocation(located('x'.repeat(33)))).toBe('malformed');
  expect(bucketLocation(located('<Name>oc</Name>'))).toBe('malformed');
  expect(bucketLocation(answer(403, error('AccessDenied')))).toBe('status');
});

const rule = (inner: string, status = 'Enabled'): string =>
  `<Rule><ID>r</ID><Status>${status}</Status>${inner}</Rule>`;
const aborts = (days: number | string): string =>
  `<AbortIncompleteMultipartUpload><DaysAfterInitiation>${days}</DaysAfterInitiation></AbortIncompleteMultipartUpload>`;
const lifecycle = (rules: string): StoreAnswer =>
  answer(200, document('LifecycleConfiguration', rules));

it('a lifecycle counts the fewest abort days of an enabled rule over the whole bucket', () => {
  expect(abortDays(lifecycle(rule(`<Filter><Prefix></Prefix></Filter>${aborts(7)}`)))).toEqual({
    value: 7,
  });
  expect(
    abortDays(lifecycle(`${rule(aborts(7))}${rule(`<Prefix></Prefix>${aborts(3)}`)}`)),
  ).toEqual({ value: 3 });
  expect(abortDays(lifecycle(rule(aborts(1), 'Disabled')))).toEqual({ value: null });
  expect(abortDays(lifecycle(rule(`<Filter><Prefix>tmp/</Prefix></Filter>${aborts(1)}`)))).toEqual({
    value: null,
  });
  const sized = `<Filter><ObjectSizeGreaterThan>10</ObjectSizeGreaterThan></Filter>${aborts(1)}`;
  expect(abortDays(lifecycle(rule(sized)))).toEqual({ value: null });
  expect(abortDays(lifecycle(rule(`<Prefix>tmp/</Prefix>${aborts(1)}`)))).toEqual({ value: null });
  expect(abortDays(lifecycle(rule('<Expiration><Days>30</Days></Expiration>')))).toEqual({
    value: null,
  });
  expect(abortDays(answer(404, error('NoSuchLifecycleConfiguration')))).toEqual({ value: null });
});

it('a lifecycle outside its schema, or failed, is no success', () => {
  expect(abortDays(lifecycle(rule(`<Unknown>x</Unknown>${aborts(1)}`)))).toBe('malformed');
  expect(abortDays(lifecycle(rule(aborts(1), 'Maybe')))).toBe('malformed');
  expect(abortDays(answer(404, error('NoSuchBucket')))).toBe('status');
  expect(abortDays(answer(200, error('InternalError')))).toBe('malformed');
});

/** Sixteen digits, so the digit pattern admits it, and one past the largest safe integer. */
const UNSAFE = '9007199254740993';

it('a size, length or day count past the safe integers is malformed, never rounded', () => {
  expect(listedParts(listed(part(1, UNSAFE)), UPLOAD)).toBe('malformed');
  expect(headObject(answer(200, '', UNSAFE))).toBe('malformed');
  expect(headObject(answer(200, '', '9007199254740991'))).toMatchObject({
    value: { byteCount: 9_007_199_254_740_991 },
  });
  expect(abortDays(lifecycle(rule(aborts(UNSAFE))))).toBe('malformed');
});

it('a parts list past a thousand parts is refused', () => {
  const parts = (count: number): string =>
    Array.from({ length: count }, (_, at) => part(at + 1)).join('');
  expect(listedParts(listed(parts(1_000)), UPLOAD)).toEqual({ value: expect.any(Array) });
  expect(listedParts(listed(parts(1_001)), UPLOAD)).toBe('malformed');
});
