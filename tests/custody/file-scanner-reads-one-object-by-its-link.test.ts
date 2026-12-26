// SPDX-License-Identifier: AGPL-3.0-only
//
// The scanner's two requests (#4004): a link of the media gate, under the
// scanner's own secret, and the object behind it, with the tag of that answer.

import { describe, expect, it } from 'vitest';
import { createObjectSource, type StoredObject } from '../../apps/file-scanner/gate.ts';
import { scanFile } from '../../apps/file-scanner/scan.ts';
import { claimedScan, engineSaying, FILE, KEY } from './file-scanner-world.ts';

const SECRET = 's'.repeat(43);
const LINK = 'https://store.example.test/bucket/key?signature=made-up';
const link = (url: unknown = LINK): Response =>
  Response.json({ type: 'object_answer', answer: { url, expiresAt: '2026-12-26T00:00:00.000Z' } });
const noSuchKey = '<?xml version="1.0"?><Error><Code>NoSuchKey</Code><Message>x</Message></Error>';
const strong = { etag: '"made-up-1"', 'content-length': '4' };
const { etag } = strong;

function asking(gate: () => Response, store: () => Response) {
  const sent: { url: string; init: RequestInit }[] = [];
  const send = (async (url: URL | string, init: RequestInit) => {
    sent.push({ url: String(url), init });
    return await Promise.resolve(sent.length === 1 ? gate() : store());
  }) as typeof fetch;
  return { sent, source: createObjectSource('https://auth.example.test/auth/v1', SECRET, send) };
}
async function opened(gate: () => Response, store: () => Response) {
  const { sent, source } = asking(gate, store);
  return { sent, object: await source.open(KEY, new AbortController().signal) };
}
const kindOf = (object: StoredObject): string =>
  object.kind === 'failed' ? object.reason : object.kind;

// oxlint-disable-next-line max-lines-per-function -- the cases share one world
describe("the scanner's way to an object", () => {
  it('asks for a read of five minutes and fetches it as it lies', async () => {
    const { sent, object } = await opened(
      () => link(),
      () => new Response('body', { headers: strong }),
    );
    expect(sent.map(({ url }) => url)).toEqual([
      'https://auth.example.test/functions/v1/media-gate',
      LINK,
    ]);
    expect(JSON.parse(String(sent[0]?.init.body))).toEqual({
      op: 'sign_read',
      operands: { key: KEY, lifeSeconds: 300 },
      budgetMs: 10_000,
    });
    expect(sent.map(({ init }) => init.redirect)).toEqual(['error', 'error']);
    expect(sent[1]?.init.headers).toEqual({ 'accept-encoding': 'identity' });
    expect(object).toMatchObject({ kind: 'object', tag: 'made-up-1' });
  });

  it.each<[string, () => Response, () => Response, string]>([
    ['the store has no such key', link, () => new Response(noSuchKey, { status: 404 }), 'absent'],
    [
      'the bucket is not there',
      link,
      () => new Response(noSuchKey.replace('NoSuchKey', 'NoSuchBucket'), { status: 404 }),
      'other',
    ],
    ['a 404 says nothing', link, () => new Response(null, { status: 404 }), 'other'],
    ['the store refuses', link, () => new Response(noSuchKey, { status: 403 }), 'other'],
    [
      'only a part is answered',
      link,
      () => new Response('b', { status: 206, headers: strong }),
      'other',
    ],
    [
      'the body is packed',
      link,
      () => new Response('b', { headers: { ...strong, 'content-encoding': 'gzip' } }),
      'other',
    ],
    [
      'no length is stated, so a body cut off early would pass for a whole one',
      link,
      () => new Response('body', { headers: { etag } }),
      'link_lost',
    ],
    [
      'the length is no number',
      link,
      () => new Response('body', { headers: { etag, 'content-length': '4, 4' } }),
      'link_lost',
    ],
    [
      'the link is not HTTPS',
      () => link('http://store.example.test/x'),
      () => new Response('body', { headers: strong }),
      'other',
    ],
    [
      'the link is no text',
      () => link(7),
      () => new Response('body', { headers: strong }),
      'other',
    ],
    [
      'the gate refuses',
      () => Response.json({ type: 'refused', code: 'GATE_REFUSED' }, { status: 401 }),
      () => new Response(),
      'other',
    ],
    [
      'the gate is down',
      () => Response.json({ type: 'unavailable' }, { status: 503 }),
      () => new Response(),
      'link_lost',
    ],
    [
      'the network fails',
      () => {
        throw new TypeError('fetch failed');
      },
      () => new Response(),
      'link_lost',
    ],
  ])('%s', async (_name, gate, store, kind) => {
    expect(kindOf((await opened(gate, store)).object)).toBe(kind);
  });

  it.each([
    ['a weak tag', { etag: 'W/"made-up-1"', 'content-length': '1' }],
    ['no tag', { 'content-length': '1' }],
  ])('answers %s as none', async (_name, headers) => {
    const { object } = await opened(link, () => new Response('b', { headers }));
    expect(object).toMatchObject({ kind: 'object', tag: undefined });
  });

  it('has a whole object of another length than declared refused as a mismatch', async () => {
    const short = FILE.slice(1);
    const headers = { etag, 'content-length': String(short.byteLength) };
    const { source } = asking(link, () => new Response(short, { headers }));
    expect(await scanFile(claimedScan(), { source, engine: engineSaying('clean') })).toMatchObject({
      kind: 'refused',
      reason: 'mismatch',
      seenBytes: short.byteLength,
    });
  });
});
