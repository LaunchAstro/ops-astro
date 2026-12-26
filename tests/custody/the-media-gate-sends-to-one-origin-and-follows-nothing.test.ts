// SPDX-License-Identifier: AGPL-3.0-only
//
// The media gate's sender (`apps/media-gate/send.ts`, #4003) against a
// hostile store. It has no pinned socket, so this holds what stands in its
// place: one origin and no other, no redirect followed, an answer cut at its
// limit, one deadline over the headers and the whole body, a transport that
// ignores its signal not waited for, and one request for one ask, whatever
// came of it. Each hostile answer is met through the gate's own handler,
// after the same ask was answered honestly.

import { createServer, type Server } from 'node:net';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { sendByFetch } from '../../apps/media-gate/send.ts';
import type { ObjectRequest } from '../../packages/core-custody/src/media-gate.ts';
import type { Hostile, Seen } from './object-store-server.ts';
import { gateKey, openGateWorld, type GateWorld } from './media-gate-world.ts';

let world: GateWorld;
beforeAll(async () => {
  world = await openGateWorld();
});
afterAll(async () => {
  await world?.close();
});

const isOpen = (seen: Seen): boolean => seen.method === 'POST' && seen.query === '?uploads=';
const isList = (seen: Seen): boolean => seen.query.includes('max-parts');
const isHead = (seen: Seen): boolean => seen.method === 'HEAD';
const isRemove = (seen: Seen): boolean => seen.method === 'DELETE';

/** The ask answers, then meets `answer` once: its fault, and the one request it cost. */
async function meets(
  op: string,
  operands: Record<string, unknown>,
  when: (seen: Seen) => boolean,
  answer: Hostile,
  budgetMs = 5_000,
): Promise<unknown> {
  expect((await world.ask('api', op, operands)).body).toMatchObject({ type: 'object_answer' });
  const before = world.store.seen.length;
  world.store.answerNext(when, answer);
  const told = await world.ask('api', op, operands, budgetMs);
  expect(told.status).toBe(200);
  expect(world.store.seen.length).toBe(before + 1);
  return told.body;
}

const faulted = (fault: string): unknown => ({ type: 'object_fault', fault, sent: true });

it.each([301, 302, 303, 307, 308, 304])(
  'a %i is a fault: its location is never asked, not even at the store itself',
  async (status) => {
    const location = `${world.store.origin}/elsewhere`;
    const answer = { status, headers: { location } };
    expect(await meets('open', { key: gateKey() }, isOpen, answer)).toEqual(faulted('redirect'));
    expect(world.store.seen.some((seen) => seen.path === '/elsewhere')).toBe(false);
  },
);

it('an answer past its limit is cut, by its bytes and not by what it declares', async () => {
  const key = gateKey();
  const opened = await world.ask('api', 'open', { key });
  const { uploadId } = (opened.body as { answer: { uploadId: string } }).answer;
  const big = { status: 200, body: 'x'.repeat(300 * 1024) };
  expect(await meets('list', { key, uploadId }, isList, big)).toEqual(faulted('too_large'));
  const small = { status: 200, body: 'x'.repeat(65 * 1024) };
  expect(await meets('open', { key: gateKey() }, isOpen, small)).toEqual(faulted('too_large'));
});

it('an answer later than the budget is cut there, and its outcome is unknown', async () => {
  const key = gateKey();
  const started = Date.now();
  const late = { status: 204, delayMs: 4_000 };
  expect(await meets('remove', { key }, isRemove, late, 300)).toEqual(faulted('timeout'));
  expect(Date.now() - started).toBeLessThan(2_000);
});

it('a store that never answers costs the budget and no more', async () => {
  const silent = await openGateWorld();
  try {
    silent.store.hold();
    const started = Date.now();
    const told = await silent.ask('api', 'head', { key: gateKey() }, 300);
    expect(told.body).toEqual(faulted('timeout'));
    expect(Date.now() - started).toBeLessThan(2_000);
    expect(silent.store.seen.length).toBe(1);
  } finally {
    await silent.close();
  }
});

it('a length or a tag the store leaves out is no answer', async () => {
  const key = gateKey();
  world.store.objects.set(key, new Uint8Array(8));
  const bare = { status: 200, headers: { 'content-length': '8' } };
  expect(await meets('head', { key }, isHead, bare)).toEqual(faulted('malformed'));
});

const requestTo = (url: string, over: Partial<ObjectRequest> = {}): ObjectRequest => ({
  method: 'GET',
  url: new URL(url),
  headers: { 'x-amz-date': '20261226T000000Z' },
  body: '',
  deadlineAt: Date.now() + 2_000,
  mostBytes: 1_024,
  ...over,
});

/** A server that writes `text` on each connection and ends it. */
async function writing(text: string, then: (origin: string) => Promise<void>): Promise<void> {
  const server: Server = createServer((socket) => {
    socket.on('error', () => {});
    socket.once('data', () => socket.end(text));
  });
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve);
  });
  try {
    await then(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
  } finally {
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
    });
  }
}

it('an answer broken off half way is a fault, never a short answer', async () => {
  await writing('HTTP/1.1 200 OK\r\ncontent-length: 100\r\n\r\nhalf', async (origin) => {
    expect(await sendByFetch(origin)(requestTo(`${origin}/b/k`), Date.now)).toEqual({
      ok: false,
      fault: 'network',
      sent: true,
    });
  });
  await writing('HTTP/1.1 200 OK\r\ncontent-length: 4\r\n\r\nfull', async (origin) => {
    expect(await sendByFetch(origin)(requestTo(`${origin}/b/k`), Date.now)).toMatchObject({
      ok: true,
      status: 200,
      contentLength: '4',
    });
  });
});

it('another origin, or a deadline already past, is refused before anything is sent', async () => {
  const fetcher = vi.fn<typeof fetch>(() => Promise.resolve(new Response('')));
  const send = sendByFetch('https://store.example.test', fetcher);
  for (const url of [
    'https://elsewhere.example.test/b/k',
    'http://store.example.test/b/k',
    'https://store.example.test:8443/b/k',
    'http://169.254.169.254/latest/meta-data',
  ])
    // oxlint-disable-next-line no-await-in-loop -- each address alone
    expect(await send(requestTo(url), Date.now)).toEqual({
      ok: false,
      fault: 'forbidden',
      sent: false,
    });
  const past = requestTo('https://store.example.test/b/k', { deadlineAt: Date.now() });
  expect(await send(past, Date.now)).toEqual({ ok: false, fault: 'lapsed', sent: false });
  expect(fetcher).not.toHaveBeenCalled();
});

it('it asks for no redirect to be followed and for plain bytes, and sends the signed headers as they are', async () => {
  const fetcher = vi.fn<typeof fetch>(() => Promise.resolve(new Response('ok')));
  const send = sendByFetch('https://store.example.test', fetcher);
  await send(requestTo('https://store.example.test/b/k'), Date.now);
  await send(requestTo('https://store.example.test/b/k', { method: 'POST', body: 'x' }), Date.now);
  const [first, second] = fetcher.mock.calls.map(([, init]) => init);
  expect(first).toMatchObject({
    method: 'GET',
    redirect: 'manual',
    headers: { 'x-amz-date': '20261226T000000Z', 'accept-encoding': 'identity' },
  });
  expect(first).not.toHaveProperty('body');
  expect(second).toMatchObject({ method: 'POST', body: 'x' });
});

it('a transport that ignores its signal, before the headers or in the body, is not waited for', async () => {
  const never = new Promise<Response>(() => {});
  const stuck = new Response(new ReadableStream({ start: (c) => c.enqueue(new Uint8Array(1)) }));
  for (const answer of [never, Promise.resolve(stuck)]) {
    const send = sendByFetch('https://store.example.test', () => answer);
    const request = requestTo('https://store.example.test/b/k', { deadlineAt: Date.now() + 100 });
    const started = Date.now();
    // oxlint-disable-next-line no-await-in-loop -- each transport alone
    expect(await send(request, Date.now)).toEqual({ ok: false, fault: 'timeout', sent: true });
    expect(Date.now() - started).toBeLessThan(1_000);
  }
});

it('a request that fails is counted as sent, and is not sent again', async () => {
  const fetcher = vi.fn<typeof fetch>(() => Promise.reject(new TypeError('no route')));
  const send = sendByFetch('https://store.example.test', fetcher);
  expect(await send(requestTo('https://store.example.test/b/k'), Date.now)).toEqual({
    ok: false,
    fault: 'network',
    sent: true,
  });
  expect(fetcher).toHaveBeenCalledTimes(1);
});
