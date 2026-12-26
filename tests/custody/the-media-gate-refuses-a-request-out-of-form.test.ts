// SPDX-License-Identifier: AGPL-3.0-only
//
// What the media gate takes for a request (#4003): its exact keys, its
// operands' exact keys, each of its type and in its bounds, in a body within
// its size and its time. Anything else is refused before the store hears of
// it. An API read names a well-formed tag, is an attachment and lives at most
// 60 seconds; a scanner read lives at most 300.

import { afterAll, beforeAll, expect, it } from 'vitest';
import { gateKey, openGateWorld, post, type Caller, type GateWorld } from './media-gate-world.ts';

let world: GateWorld;
beforeAll(async () => {
  world = await openGateWorld();
});
afterAll(async () => {
  expect(world.leaks().found).toEqual([]);
  await world?.close();
});

const REFUSED = { status: 400, body: { type: 'refused', code: 'GATE_REFUSED' } };
const MALFORMED = { status: 400, body: { type: 'refused', code: 'CUSTODY_REQUEST_MALFORMED' } };

/** Each request is refused as `refusal` says, and the store hears nothing. */
async function allRefused(asks: readonly (() => Promise<unknown>)[], refusal: object) {
  const before = world.store.seen.length;
  for (const ask of asks)
    // oxlint-disable-next-line no-await-in-loop -- each request alone
    expect(await ask()).toMatchObject(refusal);
  expect(world.store.seen.length).toBe(before);
}

/** An object in the store and the tag the gate reads of it now. */
async function held(): Promise<{ key: string; tag: string }> {
  const key = gateKey();
  world.store.objects.set(key, new Uint8Array(32).fill(7));
  const { body } = await world.ask('api', 'head', { key });
  return { key, tag: (body as { answer: { tag: string } }).answer.tag };
}

it('a request with a key too many or too few, a wrong type or a budget out of bounds is refused', async () => {
  const operands = { key: gateKey() };
  const good = { op: 'head', operands, budgetMs: 5_000 };
  expect((await world.tell('api', good)).status).toBe(200);
  const budgets = [0, -1, 1.5, 60_001, '5000', null, Number.MAX_SAFE_INTEGER];
  const bad: unknown[] = [
    null,
    [],
    'head',
    1,
    {},
    { op: 'head', operands },
    { op: 'head', budgetMs: 5_000 },
    { operands, budgetMs: 5_000 },
    { ...good, deadlineAt: Date.now() + 5_000 },
    { ...good, credentialRef: 'media' },
    { ...good, op: 1 },
    { ...good, op: ['head'] },
    { ...good, operands: null },
    { ...good, operands: [operands] },
    ...budgets.map((budgetMs) => ({ op: 'head', operands, budgetMs })),
  ];
  // `__proto__` is a key like any other to a JSON parser, so one too many.
  const raw = `{"op":"head","operands":{"key":"${operands.key}"},"budgetMs":5000,"__proto__":{}}`;
  await allRefused(
    [raw, ...bad.map((body) => JSON.stringify(body))].map(
      (body) => async () => await world.tell('api', body),
    ),
    REFUSED,
  );
});

it.each(['type', 'id', 'op', 'credentialRef', 'deadlineAt'])(
  "an operand named like custody's own %s is refused, never dropped",
  async (name) => {
    const operands = { key: gateKey(), [name]: 'x' };
    await allRefused([async () => await world.ask('api', 'head', operands)], REFUSED);
  },
);

it('an operand too many, of another type or out of bounds is refused', async () => {
  const key = gateKey();
  const [a = '', b = '', c = '', d = ''] = key.split('/');
  const bad: readonly [string, Record<string, unknown>][] = [
    ['head', {}],
    ['head', { key, bucket: 'other' }],
    ['head', { key, origin: 'https://elsewhere.example' }],
    ['head', { key: `${a}/${b}/${c}` }],
    ['head', { key: `${key}/${d}` }],
    ['head', { key: key.toUpperCase() }],
    ['head', { key: `../${b}/${c}/${d}` }],
    ['head', { key: `${key}?uploads=` }],
    ['head', { key: [key] }],
    ['remove', { key: '' }],
    ['list', { key, uploadId: 'a&max-parts=1' }],
    ['sign_part', { key, uploadId: 'up', partNumber: '1', lifeSeconds: 60 }],
    ['sign_part', { key, uploadId: 'up', partNumber: 1, lifeSeconds: 3_601 }],
    ['complete', { key, uploadId: 'up', parts: [2, 1] }],
    ['range', { key, from: 0, length: 1024 * 1024 + 1 }],
  ];
  await allRefused(
    bad.map(
      ([op, operands]) =>
        async () =>
          await world.ask('api', op, operands),
    ),
    MALFORMED,
  );
});

it.each<[string, Record<string, unknown>]>([
  ['no tag', {}],
  ['an empty tag', { tag: '' }],
  ['a tag in its quotes', { tag: '"abc-1"' }],
  ['a weak tag', { tag: 'W/abc-1' }],
  ['a tag with a space', { tag: 'abc 1' }],
  ['a tag too long', { tag: 'a'.repeat(129) }],
  ['a number for a tag', { tag: 1 }],
  ['a null tag', { tag: null }],
  ['a list for a tag', { tag: ['abc-1'] }],
])('an API read with %s is refused before the store is asked', async (_name, over) => {
  const { key, tag } = await held();
  const good = { key, lifeSeconds: 60, disposition: 'attachment' };
  expect((await world.ask('api', 'sign_read', { ...good, tag })).status).toBe(200);
  const operands = { ...good, ...over };
  await allRefused([async () => await world.ask('api', 'sign_read', operands)], REFUSED);
});

/** The life and the disposition a signed read carries. */
async function signedAs(caller: Caller, operands: Record<string, unknown>) {
  const { body } = await world.ask(caller, 'sign_read', operands);
  const { searchParams } = new URL((body as { answer: { url: string } }).answer.url);
  return [searchParams.get('X-Amz-Expires'), searchParams.get('response-content-disposition')];
}

it('an API read is an attachment and its life is cut to 60 seconds', async () => {
  const { key, tag } = await held();
  const good = { key, lifeSeconds: 60, disposition: 'attachment', tag };
  expect(await signedAs('api', { ...good, lifeSeconds: 10 })).toEqual(['10', 'attachment']);
  expect(await signedAs('api', good)).toEqual(['60', 'attachment']);
  expect(await signedAs('api', { ...good, lifeSeconds: 3_600 })).toEqual(['60', 'attachment']);
  const bad: readonly Record<string, unknown>[] = [
    { key, lifeSeconds: 60, tag },
    { ...good, disposition: 'inline' },
    { ...good, lifeSeconds: 0 },
    { ...good, lifeSeconds: 3_601 },
    { ...good, lifeSeconds: '60' },
  ];
  await allRefused(
    bad.map((operands) => async () => await world.ask('api', 'sign_read', operands)),
    REFUSED,
  );
});

it('a scanner read lives at most 300 seconds, and names nothing but its object', async () => {
  const { key, tag } = await held();
  expect(await signedAs('scanner', { key, lifeSeconds: 300 })).toEqual(['300', null]);
  const bad: readonly Record<string, unknown>[] = [
    { key, lifeSeconds: 301 },
    { key, lifeSeconds: 60, tag },
    { key, lifeSeconds: 60, disposition: 'attachment' },
  ];
  await allRefused(
    bad.map((operands) => async () => await world.ask('scanner', 'sign_read', operands)),
    REFUSED,
  );
});

/** A good request filled up with white space to `size` bytes. */
const padded = (size: number): string =>
  JSON.stringify({ op: 'head', operands: { key: gateKey() }, budgetMs: 5_000 }).padEnd(size);
/** The status a request is answered with whose body `start` writes. */
const streamed = async (
  gate: GateWorld,
  start: (controller: ReadableStreamDefaultController) => void,
): Promise<object> => {
  const response = await gate.handle(post(gate.secrets.api, new ReadableStream({ start })));
  return { status: response.status, body: (await response.json()) as unknown };
};

it('a body too large, broken off, not JSON or not text is refused', async () => {
  expect((await world.tell('api', padded(4_096))).status).toBe(200);
  await allRefused([async () => await world.tell('api', padded(4_097))], {
    ...REFUSED,
    status: 413,
  });
  const texts = ['', '{', '{"op":"head"', 'undefined'];
  await allRefused(
    [
      ...texts.map((text) => async () => await world.tell('api', text)),
      async () => await streamed(world, (c) => c.error(new Error(world.secrets.store))),
      async () =>
        await streamed(world, (c) => {
          c.enqueue(new Uint8Array([0x22, 0xff, 0x22]));
          c.close();
        }),
    ],
    REFUSED,
  );
});

it('a body that does not arrive in its time is refused', async () => {
  const hasty = await openGateWorld({ bodyMs: 50 });
  try {
    const half = new TextEncoder().encode('{');
    expect(await streamed(hasty, (c) => c.enqueue(half))).toMatchObject(REFUSED);
    expect(hasty.store.seen).toEqual([]);
  } finally {
    await hasty.close();
  }
});
