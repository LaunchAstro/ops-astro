// SPDX-License-Identifier: AGPL-3.0-only
//
// Custody's `object` message end to end, through custody's real process and a
// local S3-shaped store that checks every signature: an upload opened, two
// parts sent by the caller to URLs custody presigned, listed, completed and
// read back by HEAD and by a range of bytes that are not UTF-8; a presigned
// read; an abort of an upload the store no longer knows; a removal; and the
// bucket's location and lifecycle. Every answer custody gives is checked to
// hold the access key id at most, never the secret half, which only custody
// and the store hold.

import { afterAll, beforeAll, expect, it } from 'vitest';
import type { ObjectOutcome } from '../../packages/core-custody/src/custody.ts';
import { KEY_ID, openObjectWorld, uuidKey, within, type ObjectWorld } from './object-store-fake.ts';

let world: ObjectWorld;
const outcomes: ObjectOutcome[] = [];

beforeAll(async () => {
  world = await openObjectWorld({ lifecycleDays: 7 });
});

afterAll(async () => {
  await world?.close();
});

const call = async (op: string, operands: Record<string, unknown> = {}): Promise<ObjectOutcome> => {
  const outcome = await world.custody.object('media_store', op, operands, within(5_000));
  outcomes.push(outcome);
  return outcome;
};

const answerOf = (outcome: ObjectOutcome): Readonly<Record<string, unknown>> => {
  expect(outcome.kind).toBe('answer');
  return outcome.kind === 'answer' ? outcome.answer : {};
};

/** Bytes that are not valid UTF-8 anywhere: a decode to text would change them. */
const binary = (length: number, seed: number): Uint8Array =>
  Uint8Array.from({ length }, (_, at) => ((at * 131 + seed) % 256) | 0x80);

it('an upload opens, takes presigned parts, lists, completes and reads back the same bytes', async () => {
  const key = uuidKey();
  const { uploadId } = answerOf(await call('open', { key }));
  expect(uploadId).toEqual(expect.stringMatching(/^up_/u));
  const first = binary(700, 3);
  const second = binary(300, 7);
  for (const [partNumber, bytes] of [
    [1, first],
    [2, second],
  ] as const) {
    // oxlint-disable-next-line no-await-in-loop -- parts go up in order
    const outcome = await call('sign_part', { key, uploadId, partNumber, lifeSeconds: 60 });
    const signed = answerOf(outcome);
    expect(String(signed['url'])).toContain(`X-Amz-Credential=${KEY_ID}`);
    // oxlint-disable-next-line no-await-in-loop -- parts go up in order
    expect((await world.sendSigned('PUT', String(signed['url']), bytes)).status).toBe(200);
  }
  expect(answerOf(await call('list', { key, uploadId }))).toEqual({
    parts: [
      { partNumber: 1, byteCount: 700 },
      { partNumber: 2, byteCount: 300 },
    ],
  });
  expect(answerOf(await call('complete', { key, uploadId, parts: [1, 2] }))).toEqual({
    completed: true,
  });
  expect(answerOf(await call('head', { key }))).toEqual({
    byteCount: 1_000,
    tag: expect.stringMatching(/^[0-9a-f]{32}-1$/u) as string,
  });
  const range = answerOf(await call('range', { key, from: 650, length: 100 }));
  const whole = Buffer.concat([first, second]);
  expect(Buffer.from(String(range['bytes']), 'base64')).toEqual(whole.subarray(650, 750));
  const read = answerOf(await call('sign_read', { key, lifeSeconds: 60 }));
  expect(Buffer.from((await world.sendSigned('GET', String(read['url']))).body)).toEqual(whole);
  // The store no longer knows a completed upload: an abort answers so, and the removal takes the object.
  expect(answerOf(await call('abort', { key, uploadId }))).toEqual({ unknown: true });
  expect(answerOf(await call('remove', { key }))).toEqual({ removed: true });
  expect(answerOf(await call('head', { key }))).toEqual({ absent: true });
  expect(answerOf(await call('list', { key, uploadId }))).toEqual({ unknown: true });
});

it('the bucket reports its location and the days after which an incomplete upload is aborted', async () => {
  expect(answerOf(await call('locate'))).toEqual({ location: 'oc', bucket: 'review-media' });
  expect(answerOf(await call('lifecycle'))).toEqual({ abortDays: 7 });
  world.lifecycle = undefined;
  expect(answerOf(await call('lifecycle'))).toEqual({ abortDays: null });
});

it('no answer custody gave holds the secret half, and every one sent to the store was signed', () => {
  expect(outcomes.length).toBeGreaterThan(10);
  const text = JSON.stringify(outcomes);
  expect(text).not.toContain(world.secret);
  expect(text).not.toContain(Buffer.from(world.secret).toString('base64'));
  expect(world.custody.stderr()).not.toContain(world.secret);
  const sentByCustody = world.seen.filter((seen) => !seen.query.includes('X-Amz-Signature'));
  expect(sentByCustody.length).toBeGreaterThan(8);
  for (const seen of sentByCustody) {
    expect(String(seen.headers['authorization'])).toContain(`Credential=${KEY_ID}/`);
    expect(String(seen.headers['authorization'])).not.toContain(world.secret);
  }
});
