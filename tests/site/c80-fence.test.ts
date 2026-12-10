// SPDX-License-Identifier: AGPL-3.0-only
//
// C80: the fenced capture (C18-1). Catalogued pages only, its own pool, no
// provider credential, no private network, the hard denies checked on the
// resolved address at every redirect, and every connection pinned to the
// address that was checked.

import { describe, expect, it } from 'vitest';
import {
  checkPageAllowed,
  fencedFetch,
  isDeniedAddress,
  type FenceRefusal,
} from '../../packages/core-connectors/src/index.ts';
import {
  ABOUT,
  POOL,
  PUBLIC_V4,
  SERVICES,
  html,
  resolverOf,
  transportOf,
} from './c80-fence-world.ts';

describe('C80 capture pool allowlist', () => {
  it('allows the agency catalogued pages and nothing else on that host', () => {
    expect(checkPageAllowed(ABOUT, POOL).ok).toBe(true);
    for (const url of [
      'https://www.example.com/contact',
      'https://www.example.com/about/',
      'https://www.example.com/about?x=1',
      'https://www.example.com/about#top',
      'http://www.example.com/about',
      // Userinfo on the catalogued host, built so it does not read as a mail address.
      `https://user:pw${'@'}www.example.com/about`,
      'https://www.example.com:8443/about',
      'https://www.example.com./about',
      'https://WWW.EXAMPLE.COM/%61bout',
      'file:///etc/passwd',
      'not a url',
    ]) {
      expect(checkPageAllowed(url, POOL), url).toMatchObject({
        ok: false,
        code: 'CAPTURE_HOST_NOT_CATALOGUED',
      });
    }
  });

  it('refuses another catalogued host until three distinct other-company pool reviews are closed (D17-14)', () => {
    const other = 'https://client.example.org/';
    expect(checkPageAllowed(other, POOL)).toMatchObject({ code: 'CAPTURE_POOL_REVIEWS_OPEN' });
    const two = { ...POOL, closedPoolReviews: ['review-a', 'review-b', 'review-b'] };
    expect(checkPageAllowed(other, two)).toMatchObject({ code: 'CAPTURE_POOL_REVIEWS_OPEN' });
    const three = { ...POOL, closedPoolReviews: ['review-a', 'review-b', 'review-c'] };
    expect(checkPageAllowed(other, three).ok).toBe(true);
  });
});

describe('C80 capture pool allowlist, review identities', () => {
  // Security review of P25, low 4: any three distinct strings opened the pool.
  it('keeps the pool closed on blank identities or one identity spelt with spaces', () => {
    const other = 'https://client.example.org/';
    for (const reviews of [
      ['', ' ', '  '],
      [' a', 'a', 'a '],
      ['\t', '\n', 'review-a'],
    ]) {
      expect(
        checkPageAllowed(other, { ...POOL, closedPoolReviews: reviews }),
        JSON.stringify(reviews),
      ).toMatchObject({ ok: false, code: 'CAPTURE_POOL_REVIEWS_OPEN' });
    }
  });
});

describe('C80 capture pool allowlist', () => {
  it('sends no credential of any kind and no header the fence did not set', async () => {
    const transport = transportOf(() => html('<p>We walk alongside you.</p>'));
    const result = await fencedFetch(ABOUT, {
      pool: POOL,
      resolve: resolverOf([PUBLIC_V4]),
      transport,
      kind: 'document',
    });
    expect(result.ok).toBe(true);
    const headers = transport.seen[0]?.headers ?? {};
    expect(Object.keys(headers).toSorted()).toEqual(['accept', 'user-agent']);
  });

  it('fetches a stylesheet only from the page host it belongs to', async () => {
    const transport = transportOf(() => ({
      kind: 'answer',
      status: 200,
      headers: { 'content-type': 'text/css' },
      body: new TextEncoder().encode('p{}'),
    }));
    const options = { pool: POOL, resolve: resolverOf([PUBLIC_V4]), transport };
    const own = await fencedFetch('https://www.example.com/_astro/site.css', {
      ...options,
      kind: 'stylesheet',
      page: ABOUT,
    });
    expect(own.ok).toBe(true);
    const foreign = await fencedFetch('https://cdn.example.net/site.css', {
      ...options,
      kind: 'stylesheet',
      page: ABOUT,
    });
    expect(foreign).toMatchObject({ ok: false, code: 'CAPTURE_HOST_NOT_CATALOGUED' });
  });
});

describe('C80 dns rebinding', () => {
  it.each([
    '127.0.0.1',
    '10.1.2.3',
    '172.16.0.1',
    '192.168.1.1',
    '169.254.169.254',
    '100.64.0.1',
    '0.0.0.0',
    '224.0.0.1',
    '::1',
    '::',
    'fd00::1',
    'fe80::1',
    '::ffff:127.0.0.1',
    '::ffff:7f00:1',
    '64:ff9b::a9fe:a9fe',
    '2002:7f00:1::',
    '100:0:0:1::',
    '100:0:0:1::1',
    '100:0:0:1:ffff:ffff:ffff:ffff',
    '0100:0000:0000:0001:0000:0000:0000:0001',
    '3fff::',
    '3fff::1',
    '3fff:fff:ffff:ffff:ffff:ffff:ffff:ffff',
    '3FFF:0FFF:FFFF:FFFF:FFFF:FFFF:FFFF:FFFF',
    '5f00::',
    '5f00::1',
    '5f00:ffff:ffff:ffff:ffff:ffff:ffff:ffff',
    '5F00:0000:0000:0000:0000:0000:0000:0001',
    '1fff:ffff:ffff:ffff:ffff:ffff:ffff:ffff',
    '4000::',
    '4000::1',
    '8000::1',
  ])('denies %s', (address) => {
    expect(isDeniedAddress(address)).toBe(true);
  });

  it('allows a public address', () => {
    expect(isDeniedAddress(PUBLIC_V4)).toBe(false);
    expect(isDeniedAddress('2606:2800:21f:cb07:6820:80da:af6b:8b2c')).toBe(false);
  });

  it.each([
    '2000::',
    '3ffe:ffff:ffff:ffff:ffff:ffff:ffff:ffff',
    '3fff:1000::',
    '3fff:ffff:ffff:ffff:ffff:ffff:ffff:ffff',
  ])('keeps global unicast outside the denied prefixes available: %s', (address) => {
    expect(isDeniedAddress(address)).toBe(false);
  });

  it.each(['100:0:0:1::1', '3fff::1', '5f00::1'])(
    'refuses capture before connecting to non-global IPv6 %s',
    async (address) => {
      const transport = transportOf(() => html('<p>ok</p>'));
      const result = await fencedFetch(ABOUT, {
        pool: POOL,
        resolve: resolverOf([address]),
        transport,
        kind: 'document',
      });
      expect(result).toMatchObject({ ok: false, code: 'CAPTURE_ADDRESS_DENIED' });
      expect(transport.seen).toHaveLength(0);
    },
  );

  it('connects to the address it checked, and never asks DNS again for that hop', async () => {
    const resolve = resolverOf([PUBLIC_V4], ['127.0.0.1']);
    const transport = transportOf(() => html('<p>ok</p>'));
    const result = await fencedFetch(ABOUT, { pool: POOL, resolve, transport, kind: 'document' });
    expect(result.ok).toBe(true);
    expect(resolve.calls).toEqual(['www.example.com']);
    expect(transport.seen.map((seen) => seen.address)).toEqual([PUBLIC_V4]);
  });
});

describe('C80 dns rebinding', () => {
  it('refuses an answer that mixes a public and a private address', async () => {
    const transport = transportOf(() => html('<p>ok</p>'));
    const recorded: FenceRefusal[] = [];
    const result = await fencedFetch(ABOUT, {
      pool: POOL,
      resolve: resolverOf([PUBLIC_V4, '10.0.0.5']),
      transport,
      kind: 'document',
      record: (refusal) => recorded.push(refusal),
    });
    expect(result).toMatchObject({ ok: false, code: 'CAPTURE_ADDRESS_DENIED' });
    expect(transport.seen).toHaveLength(0);
    expect(recorded.map((entry) => entry.code)).toEqual(['CAPTURE_ADDRESS_DENIED']);
  });

  it('checks the resolved address again at a redirect, and refuses one that rebinds to a private address', async () => {
    const transport = transportOf((request) =>
      request.url.pathname === '/about'
        ? { kind: 'answer', status: 301, headers: { location: SERVICES }, body: new Uint8Array() }
        : html('<p>ok</p>'),
    );
    const result = await fencedFetch(ABOUT, {
      pool: POOL,
      resolve: resolverOf([PUBLIC_V4], ['169.254.169.254']),
      transport,
      kind: 'document',
    });
    expect(result).toMatchObject({ ok: false, code: 'CAPTURE_ADDRESS_DENIED' });
    expect(transport.seen).toHaveLength(1);
  });

  it('refuses when the socket reached an address other than the one checked', async () => {
    const transport = transportOf(() => ({ kind: 'address_changed' }));
    const result = await fencedFetch(ABOUT, {
      pool: POOL,
      resolve: resolverOf([PUBLIC_V4]),
      transport,
      kind: 'document',
    });
    expect(result).toMatchObject({ ok: false, code: 'CAPTURE_ADDRESS_CHANGED' });
  });
});
