// SPDX-License-Identifier: AGPL-3.0-only
//
// The hosted API's client for its media gate (`apps/api/media-gate-client.ts`,
// #4003). Its address comes from the sign-in issuer alone, no redirect is
// followed and nothing is asked twice. The deadline goes out as a budget; one
// already past, or too far ahead, is refused here and nothing is sent. It
// takes an exact answer at its own status and nothing near one: what it can't
// read is an outcome nobody knows, never a refusal and never a success.

import { randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { createMediaGateClient } from '../../apps/api/media-gate-client.ts';
import { custodyObjectStore } from '../../packages/core-custody/src/index.ts';
import { callerSecret, GATE_URL, gateKey, ISSUER } from './media-gate-world.ts';

const secret = callerSecret();
const key = gateKey();
const answering = (reply: () => Response | Promise<Response>) => {
  const send = vi.fn<typeof fetch>(async () => await reply());
  return { send, client: createMediaGateClient(ISSUER, secret, send) };
};
const json = (body: unknown, status = 200): Response => Response.json(body, { status });
const inFiveSeconds = (): number => Date.now() + 5_000;
/** A gate that never answers, and one that answers its headers and no more than a byte. */
const silent = (): Promise<Response> => new Promise<Response>(() => {});
const stuck = (): Response =>
  new Response(new ReadableStream({ start: (c) => c.enqueue(new Uint8Array([0x7b])) }));

it('it asks the one endpoint its issuer names, with its secret, its budget and no redirect', async () => {
  const { send, client } = answering(() =>
    json({ type: 'object_answer', answer: { absent: true } }),
  );
  expect(await client('media', 'head', { key }, inFiveSeconds())).toEqual({
    kind: 'answer',
    answer: { absent: true },
  });
  expect(send).toHaveBeenCalledTimes(1);
  const [url, init] = send.mock.calls[0] ?? [];
  expect(String(url)).toBe(GATE_URL);
  expect(init).toMatchObject({
    method: 'POST',
    redirect: 'error',
    headers: { authorization: `Bearer ${secret}`, 'content-type': 'application/json' },
  });
  const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
  expect(Object.keys(body).toSorted()).toEqual(['budgetMs', 'op', 'operands']);
  expect(body).toMatchObject({ op: 'head', operands: { key } });
  expect(body['budgetMs']).toBeGreaterThan(4_000);
  expect(body['budgetMs']).toBeLessThanOrEqual(5_000);
});

it.each([
  'http://project.example.test/auth/v1',
  'https://project.example.test/',
  'https://project.example.test/auth/v1/',
  'https://project.example.test/elsewhere',
  'https://name:pass@example.test/auth/v1',
  'https://project.example.test/auth/v1?x=1',
  'https://project.example.test/auth/v1#x',
])('an issuer that is not the hosted HTTPS one makes no client: %s', (issuer) => {
  expect(() => createMediaGateClient(issuer, secret)).toThrow(/GOTRUE_URL/u);
});

it('a secret out of its form makes no client, and is not repeated', () => {
  for (const bad of ['', 'planted-short-word', `${'x'.repeat(43)} `]) {
    expect(() => createMediaGateClient(ISSUER, bad)).toThrow(
      'MEDIA_GATE_API_SECRET must be a random caller secret.',
    );
  }
});

it('a deadline past, too far ahead or no whole number is refused here, and nothing is sent', async () => {
  const { send, client } = answering(() => json({}));
  expect(await client('media', 'head', { key }, Date.now())).toEqual({
    kind: 'refused',
    code: 'SEND_LAPSED',
  });
  for (const deadlineAt of [Date.now() + 62_000, Date.now() + 5_000.5, Number.NaN, Infinity])
    // oxlint-disable-next-line no-await-in-loop -- each deadline alone
    expect(await client('media', 'head', { key }, deadlineAt)).toEqual({
      kind: 'refused',
      code: 'CUSTODY_REQUEST_MALFORMED',
    });
  expect(send).not.toHaveBeenCalled();
});

it.each<[string, () => Response, unknown]>([
  [
    'a fault',
    () => json({ type: 'object_fault', fault: 'timeout', sent: true }),
    { kind: 'fault', fault: 'timeout', sent: true },
  ],
  [
    'a refusal of the ask',
    () => json({ type: 'refused', code: 'CUSTODY_REQUEST_MALFORMED' }, 400),
    { kind: 'refused', code: 'CUSTODY_REQUEST_MALFORMED' },
  ],
  [
    'a refusal of the caller',
    () => json({ type: 'refused', code: 'GATE_REFUSED' }, 401),
    { kind: 'refused', code: 'GATE_REFUSED' },
  ],
])('%s is told as it is', async (_name, reply, outcome) => {
  expect(await answering(reply).client('media', 'head', { key }, inFiveSeconds())).toEqual(outcome);
});

it.each<[string, () => Response | Promise<Response>]>([
  ['the gate failing', () => json({ type: 'unavailable' }, 503)],
  [
    "the provider's own error page",
    () => new Response('<html>Bad gateway</html>', { status: 502 }),
  ],
  ["the provider's own refusal", () => json({ code: 401, message: 'Missing header' }, 401)],
  ['an answer at a failed status', () => json({ type: 'object_answer', answer: {} }, 500)],
  ['a refusal at a success status', () => json({ type: 'refused', code: 'GATE_REFUSED' })],
  ['a refusal of another name', () => json({ type: 'refused', code: 'OTHER' }, 400)],
  ['a field too many', () => json({ type: 'object_answer', answer: {}, leaked: secret })],
  ['an answer that is no object', () => json({ type: 'object_answer', answer: 'x' })],
  ['an answer that is a list', () => json({ type: 'object_answer', answer: [] })],
  ['a fault of another name', () => json({ type: 'object_fault', fault: secret, sent: true })],
  ['a fault that does not say', () => json({ type: 'object_fault', fault: 'timeout' })],
  ['no JSON', () => new Response('{')],
  ['nothing', () => new Response('')],
  ['a list', () => json([])],
  ['more than its limit', () => json({ type: 'object_answer', answer: { x: 'x'.repeat(66_000) } })],
  ['no route', () => Promise.reject(new TypeError(`fetch failed ${secret}`))],
])('%s is an outcome nobody knows, told once and never asked again', async (_name, reply) => {
  const { send, client } = answering(reply);
  expect(await client('media', 'remove', { key }, inFiveSeconds())).toEqual({ kind: 'lost' });
  expect(send).toHaveBeenCalledTimes(1);
});

it('a range may be a whole mebibyte, and not more', async () => {
  const mebibyte = Buffer.alloc(1024 * 1024, 7).toString('base64');
  const whole = answering(() => json({ type: 'object_answer', answer: { bytes: mebibyte } }));
  const business = key.split('/')[0] ?? '';
  const store = custodyObjectStore({ object: whole.client }, 'media', business);
  expect(await store.readRange(key, 0, 1024 * 1024)).toHaveLength(1024 * 1024);
  const more = answering(() =>
    json({ type: 'object_answer', answer: { bytes: 'x'.repeat(1_500_000) } }),
  );
  expect(await more.client('media', 'range', {}, inFiveSeconds())).toEqual({ kind: 'lost' });
});

it('a gate that never answers, headers or body, is waited for a second past the deadline and no more', async () => {
  for (const reply of [silent, stuck]) {
    const { send, client } = answering(reply);
    const started = Date.now();
    // oxlint-disable-next-line no-await-in-loop -- each gate alone
    const outcome = await client('media', 'complete', { key }, Date.now() + 100);
    expect(['expired', 'lost']).toContain(outcome.kind);
    expect(Date.now() - started).toBeGreaterThanOrEqual(1_000);
    expect(Date.now() - started).toBeLessThan(2_500);
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
  }
});

it('whatever the gate did not say, the store is unavailable to the app, never empty or done', async () => {
  const business = randomUUID();
  const own = gateKey(business);
  for (const reply of [
    () => json({ type: 'unavailable' }, 503),
    () => json({ type: 'object_fault', fault: 'network', sent: true }),
    () => json({ type: 'refused', code: 'GATE_REFUSED' }, 401),
  ]) {
    const store = custodyObjectStore({ object: answering(reply).client }, 'media', business);
    const calls = [
      store.open(own),
      store.listParts(own, 'up'),
      store.complete(own, 'up', [1]),
      store.abort(own, 'up'),
      store.remove(own),
      store.head(own),
      store.signRead(own, 60, undefined, 'attachment', 'abc-1'),
    ];
    // oxlint-disable-next-line no-await-in-loop -- each answer alone
    expect(await Promise.all(calls)).toEqual(calls.map(() => ({ refused: 'STORE_UNAVAILABLE' })));
  }
});
