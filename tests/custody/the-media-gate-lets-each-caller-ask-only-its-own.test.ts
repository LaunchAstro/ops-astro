// SPDX-License-Identifier: AGPL-3.0-only
//
// The media gate's door (#4003), in this process against a local store: a
// secret is judged before one byte of the body is read, both secrets are
// compared every time, and each caller asks its own list alone. The scanner
// signs a read and nothing else; nobody asks the bucket's settings. The
// budget runs on the gate's own clock from the request's arrival. No answer
// and no line of a log holds a planted secret, whatever the store or the
// gate's own fault says.

import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { timingSafeEqual } from 'node:crypto';
import { createMediaGateHandler } from '../../apps/media-gate/handler.ts';
import { BUCKET, errorDocument, NAMESPACE, type Seen } from './object-store-server.ts';
import {
  callerSecret,
  GATE_URL,
  gateKey,
  openGateWorld,
  post,
  settingsOf,
  type GateWorld,
} from './media-gate-world.ts';

vi.mock('node:crypto', async (original) => {
  const actual = await original<typeof import('node:crypto')>();
  return { ...actual, timingSafeEqual: vi.fn(actual.timingSafeEqual) };
});

let world: GateWorld;
const logged: string[] = [];

beforeAll(async () => {
  for (const level of ['log', 'info', 'warn', 'error', 'debug'] as const)
    vi.spyOn(console, level).mockImplementation((...words: unknown[]) => {
      logged.push(words.map(String).join(' '));
    });
  world = await openGateWorld();
});
afterAll(async () => {
  vi.restoreAllMocks();
  await world?.close();
});

const REFUSED = { type: 'refused', code: 'GATE_REFUSED' };
const isOpen = (seen: Seen): boolean => seen.method === 'POST';

/** A body of endless mebibytes that counts how often it is read. */
function endless(): { body: ReadableStream<Uint8Array>; reads: () => number } {
  let reads = 0;
  const source = {
    pull(controller: ReadableStreamDefaultController<Uint8Array>): void {
      reads += 1;
      controller.enqueue(new Uint8Array(1024 * 1024));
    },
  };
  return { body: new ReadableStream(source, { highWaterMark: 0 }), reads: () => reads };
}

it('a wrong or missing secret is refused and not a byte of the body is read, however large', async () => {
  const before = world.store.seen.length;
  const { api, store } = world.secrets;
  for (const secret of [
    undefined,
    '',
    callerSecret(),
    `${api}x`,
    api.slice(1),
    store,
    'x'.repeat(50_000),
  ]) {
    const { body, reads } = endless();
    // oxlint-disable-next-line no-await-in-loop -- each secret alone
    const response = await world.handle(post(secret, body));
    expect(response.status).toBe(401);
    // oxlint-disable-next-line no-await-in-loop -- each secret alone
    expect(await response.json()).toEqual(REFUSED);
    expect(reads()).toBe(0);
  }
  const bare = new Request(post(undefined, '{}'), { headers: { authorization: api } });
  expect((await world.handle(bare)).status).toBe(401);
  expect(world.store.seen.length).toBe(before);
});

it('both secrets are compared for every request, whichever caller it is, or none', async () => {
  const key = gateKey();
  for (const secret of [world.secrets.api, world.secrets.scanner, callerSecret()]) {
    vi.mocked(timingSafeEqual).mockClear();
    // oxlint-disable-next-line no-await-in-loop -- each caller alone
    await world.handle(post(secret, JSON.stringify({ op: 'head', operands: { key } })));
    expect(vi.mocked(timingSafeEqual)).toHaveBeenCalledTimes(2);
  }
});

it('only a POST is heard, and every answer is kept by no cache', async () => {
  const headers = { authorization: `Bearer ${world.secrets.api}` };
  for (const method of ['GET', 'HEAD', 'PUT', 'DELETE', 'OPTIONS']) {
    // oxlint-disable-next-line no-await-in-loop -- each method alone
    const response = await world.handle(new Request(GATE_URL, { method, headers }));
    expect(response.status).toBe(405);
    expect(response.headers.get('cache-control')).toBe('private, no-store');
  }
});

/** Every operation the API may ask, each in its own form. */
const goodAsks = (key: string, tag: string): readonly [string, Record<string, unknown>][] => [
  ['open', { key }],
  ['sign_part', { key, uploadId: 'up_one', partNumber: 1, lifeSeconds: 300 }],
  ['list', { key, uploadId: 'up_one' }],
  ['complete', { key, uploadId: 'up_one', parts: [1] }],
  ['head', { key }],
  ['range', { key, from: 0, length: 16 }],
  ['abort', { key, uploadId: 'up_one' }],
  ['remove', { key: gateKey() }],
  ['sign_read', { key, lifeSeconds: 60, disposition: 'attachment', tag }],
];

it("each caller asks its own list alone: the scanner signs a read, and the bucket's settings are nobody's", async () => {
  const key = gateKey();
  world.store.objects.set(key, new Uint8Array(32));
  const { body } = await world.ask('api', 'head', { key });
  const asks = goodAsks(key, (body as { answer: { tag: string } }).answer.tag);
  for (const [op, operands] of asks) {
    // oxlint-disable-next-line no-await-in-loop -- each operation alone
    const told = await world.ask('api', op, operands);
    const answered = { status: 200, body: { type: 'object_answer' } };
    expect({ op, ...told }).toMatchObject({ op, ...answered });
  }
  const before = world.store.seen.length;
  for (const [op, operands] of asks.slice(0, -1))
    // oxlint-disable-next-line no-await-in-loop -- each operation alone
    expect(await world.ask('scanner', op, operands)).toMatchObject({ status: 403, body: REFUSED });
  const nobodys = ['locate', 'lifecycle', 'OPEN', '', 'toString', '__proto__', 'constructor'];
  for (const caller of ['api', 'scanner'] as const)
    for (const op of nobodys)
      // oxlint-disable-next-line no-await-in-loop -- each operation alone
      expect(await world.ask(caller, op, {})).toMatchObject({ status: 403, body: REFUSED });
  expect(world.store.seen.length).toBe(before);
  const read = await world.ask('scanner', 'sign_read', { key, lifeSeconds: 300 });
  expect(read).toMatchObject({
    status: 200,
    body: { type: 'object_answer', answer: { url: expect.stringContaining(key) as string } },
  });
});

it('the budget runs from the arrival, on the clock the gate has itself', async () => {
  // A clock an hour behind this machine's: the caller's own time never enters.
  const start = Date.now() - 3_600_000;
  const deadlines: number[] = [];
  const handle = createMediaGateHandler({
    settings: settingsOf(world.secrets, 'https://store.example.test'),
    now: () => start,
    send: (request) => {
      deadlines.push(request.deadlineAt);
      return Promise.resolve({ ok: false, fault: 'network', sent: true });
    },
  });
  const ask = { op: 'head', operands: { key: gateKey() }, budgetMs: 1_000 };
  const response = await handle(post(world.secrets.api, JSON.stringify(ask)));
  expect(await response.json()).toEqual({ type: 'object_fault', fault: 'network', sent: true });
  expect(deadlines).toEqual([start + 1_000]);
});

it('a store that echoes its key is not passed on, in an answer or an error', async () => {
  const { store: secret } = world.secrets;
  const key = gateKey();
  for (const echoed of [secret, Buffer.from(secret).toString('base64')]) {
    const body = `<InitiateMultipartUploadResult xmlns="${NAMESPACE}"><Bucket>${BUCKET}</Bucket><Key>${key}</Key><UploadId>${echoed}</UploadId></InitiateMultipartUploadResult>`;
    world.store.answerNext(isOpen, { status: 200, body });
    // oxlint-disable-next-line no-await-in-loop -- one echo at a time
    expect((await world.ask('api', 'open', { key })).body).toEqual({
      type: 'object_fault',
      fault: 'withheld',
      sent: true,
    });
  }
  world.store.answerNext(isOpen, { status: 403, body: errorDocument(secret) });
  expect((await world.ask('api', 'open', { key })).body).toMatchObject({ fault: 'status' });
});

it("the gate's own fault is told as unknown, without a word of it", async () => {
  const { api, scanner, store } = world.secrets;
  const failing = await openGateWorld({
    send: () => Promise.reject(new Error(`${api} ${scanner} ${store}`)),
  });
  try {
    const told = await failing.ask('api', 'open', { key: gateKey() });
    expect([told.status, told.text]).toEqual([503, '{"type":"unavailable"}']);
    const deadline = Date.now() + 5_000;
    const outcome = await failing.client('media', 'open', { key: gateKey() }, deadline);
    expect(outcome).toEqual({ kind: 'lost' });
  } finally {
    await failing.close();
  }
});

it('no answer above and no line of a log holds a planted secret', () => {
  const { answers, found } = world.leaks();
  expect(answers).toBeGreaterThan(30);
  expect(found).toEqual([]);
  expect(logged).toEqual([]);
});
