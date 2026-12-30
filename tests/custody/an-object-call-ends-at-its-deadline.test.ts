// SPDX-License-Identifier: AGPL-3.0-only
//
// One absolute deadline on each `object` call, through custody's real
// process: a call whose deadline has passed is refused and nothing reaches
// the store; a deadline further ahead than one call may take is refused; a
// store that holds its answer is cut at the deadline, the call sent and its
// outcome unknown; and a custody process that is stopped past the deadline
// leaves its caller answered `expired` a short grace after it, and when
// custody runs again it sends nothing of the call it was handed late. A
// completion whose second request cannot even connect is still reported
// sent: its fresh parts list was already written.

import { afterAll, beforeAll, expect, it } from 'vitest';
import { OBJECT_GRACE_MS } from '../../packages/core-custody/src/custody.ts';
import {
  BUCKET,
  NAMESPACE,
  openObjectWorld,
  uuidKey,
  within,
  type ObjectWorld,
} from './object-store-fake.ts';

let world: ObjectWorld;

beforeAll(async () => {
  world = await openObjectWorld();
});

afterAll(async () => {
  await world?.close();
});

const head = async (deadlineAt: number) =>
  await world.custody.object('media_store', 'head', { key: uuidKey() }, deadlineAt);

it('a call whose deadline has passed is refused and nothing is sent', async () => {
  expect(await head(within(2_000))).toEqual({ kind: 'answer', answer: { absent: true } });
  const before = world.seen.length;
  expect(await head(Date.now() - 1)).toEqual({ kind: 'refused', code: 'SEND_LAPSED' });
  expect(world.seen.length).toBe(before);
});

it('a deadline further ahead than one call may take is refused', async () => {
  const before = world.seen.length;
  expect(await head(within(120_000))).toEqual({
    kind: 'refused',
    code: 'CUSTODY_REQUEST_MALFORMED',
  });
  expect(world.seen.length).toBe(before);
});

it('a custody stopped past the deadline leaves the caller expired, and sends nothing when it runs again', async () => {
  const before = world.seen.length;
  process.kill(world.custody.pid, 'SIGSTOP');
  const started = Date.now();
  let outcome;
  try {
    outcome = await head(within(300));
  } finally {
    process.kill(world.custody.pid, 'SIGCONT');
  }
  expect(outcome).toEqual({ kind: 'expired' });
  expect(Date.now() - started).toBeGreaterThanOrEqual(300 + OBJECT_GRACE_MS - 50);
  expect(Date.now() - started).toBeLessThan(300 + OBJECT_GRACE_MS + 1_500);
  // Custody takes the message up now, past its deadline: it is refused there and nothing is sent.
  expect(await head(within(2_000))).toEqual({ kind: 'answer', answer: { absent: true } });
  // The later call's two asks for an absent object, and nothing of the late one's.
  expect(world.seen.slice(before).map((seen) => seen.method)).toEqual(['HEAD', 'GET']);
});

it('a store that holds its answer is cut at the deadline: sent, and its outcome unknown', async () => {
  world.hold();
  const started = Date.now();
  expect(await head(within(500))).toEqual({ kind: 'fault', fault: 'timeout', sent: true });
  expect(Date.now() - started).toBeLessThan(500 + OBJECT_GRACE_MS);
});

it('a completion whose second request cannot connect is sent, since its fresh list was written', async () => {
  const own = await openObjectWorld();
  try {
    const key = uuidKey();
    const uploadId = 'up_listed_once';
    const listed = `<ListPartsResult xmlns="${NAMESPACE}"><Bucket>${BUCKET}</Bucket><Key>${key}</Key><UploadId>${uploadId}</UploadId><IsTruncated>false</IsTruncated><Part><PartNumber>1</PartNumber><ETag>"a"</ETag><Size>5</Size></Part></ListPartsResult>`;
    // The store answers the fresh list, then stops listening before the completion connects.
    own.answerNext((seen) => seen.method === 'GET', { status: 200, body: listed, stop: true });
    const outcome = await own.custody.object(
      'media_store',
      'complete',
      { key, uploadId, parts: [1] },
      within(5_000),
    );
    expect(outcome).toEqual({ kind: 'fault', fault: 'network', sent: true });
    expect(own.seen.map((seen) => seen.method)).toEqual(['GET']);
  } finally {
    await own.close();
  }
});
