// SPDX-License-Identifier: AGPL-3.0-only
//
// The sealing of a renewable session's kept tokens (`renewal-sealing.ts`). A
// sealed token opens only under the key it was sealed with, for the session
// and the column it was sealed for; a value altered by one character opens
// under nothing. The largest token the row takes, sealed, still fits the
// table's check. The key setting names itself in a problem and never its value.

import { randomBytes } from 'node:crypto';
import { expect, it } from 'vitest';
import {
  createRenewalSealer,
  renewalKeyFrom,
} from '../../packages/core-records/src/identity/renewal-sealing.ts';

const SESSION = '6f1c2b8e-3a4d-4e5f-8a9b-0c1d2e3f4a5b';
const OTHER_SESSION = '0b7e4c1a-9d2f-4a8e-b3c5-6d7e8f9a0b1c';
const SEALED = /^v1\.[A-Za-z0-9_-]+$/u;

it('a sealed token opens under its key for its session and column, and under nothing else', () => {
  const sealer = createRenewalSealer(randomBytes(32));
  const sealed = sealer.seal('kept-refresh-token', SESSION, 'refresh');
  expect(sealed).toMatch(SEALED);
  expect(sealed).not.toContain('kept-refresh-token');
  expect(sealer.open(sealed, SESSION, 'refresh')).toBe('kept-refresh-token');
  expect(sealer.open(sealed, SESSION.toUpperCase(), 'refresh')).toBe('kept-refresh-token');

  expect(createRenewalSealer(randomBytes(32)).open(sealed, SESSION, 'refresh')).toBeUndefined();
  expect(sealer.open(sealed, OTHER_SESSION, 'refresh')).toBeUndefined();
  expect(sealer.open(sealed, SESSION, 'access')).toBeUndefined();
});

it('the same token sealed twice reads differently, and an altered or malformed value opens under nothing', () => {
  const sealer = createRenewalSealer(randomBytes(32));
  const sealed = sealer.seal('kept-access-token', SESSION, 'access');
  expect(sealer.seal('kept-access-token', SESSION, 'access')).not.toBe(sealed);
  const body = sealed.slice(3);
  for (let at = 0; at < body.length; at += 1) {
    const swapped = body[at] === 'A' ? 'B' : 'A';
    const altered = `v1.${body.slice(0, at)}${swapped}${body.slice(at + 1)}`;
    expect(sealer.open(altered, SESSION, 'access'), `character ${String(at)}`).toBeUndefined();
  }
  for (const malformed of ['', 'v1.', 'v2.' + body, body, `${sealed}.x`, 'v1.AAAA']) {
    expect(sealer.open(malformed, SESSION, 'access'), malformed).toBeUndefined();
  }
});

it('the largest token each column takes, sealed, fits the table check', () => {
  const sealer = createRenewalSealer(randomBytes(32));
  const refresh = sealer.seal('r'.repeat(512), SESSION, 'refresh');
  const access = sealer.seal('a'.repeat(8192), SESSION, 'access');
  expect(refresh).toMatch(SEALED);
  expect(refresh.length).toBeLessThanOrEqual(800);
  expect(access).toMatch(SEALED);
  expect(access.length).toBeLessThanOrEqual(11_000);
});

it('the key setting: unset is no key, 32 bytes is the key, anything else a problem that never repeats it', () => {
  expect(renewalKeyFrom()).toBeUndefined();
  expect(renewalKeyFrom('')).toBeUndefined();
  const key = randomBytes(32);
  expect(renewalKeyFrom(key.toString('base64'))).toEqual(key);
  expect(renewalKeyFrom(key.toString('base64url'))).toEqual(key);
  for (const wrong of [
    randomBytes(16).toString('base64'),
    randomBytes(33).toString('base64'),
    'x',
  ]) {
    const problem = renewalKeyFrom(wrong);
    expect(typeof problem).toBe('string');
    expect(problem).toContain('SESSION_RENEWAL_KEY');
    expect(problem).not.toContain(wrong);
  }
  expect(() => createRenewalSealer(randomBytes(16))).toThrow();
});
