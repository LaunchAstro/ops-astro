// SPDX-License-Identifier: AGPL-3.0-only
//
// The renewal is switched off until the deployment holds the key its kept
// tokens are sealed under, `SESSION_RENEWAL_KEY`. Unset, the composed API is
// given no renewal, so every trade gets today's cookie and the renewal routes
// answer unavailable; set, it is given one. A key of the wrong size stops the
// function from starting, naming the setting and never its value.
//
// No database and no network: the connections are never opened.

import { randomBytes } from 'node:crypto';
import { beforeEach, expect, it, vi } from 'vitest';
import { createFunctionHandler } from '../../apps/api/function.ts';
import { ISSUER } from './fixture.ts';

const given: Record<string, unknown>[] = [];

vi.mock('../../apps/api/app.ts', async (original) => {
  const real = await original<typeof import('../../apps/api/app.ts')>();
  return {
    ...real,
    createApi: (options: Record<string, unknown>) => {
      given.push(options);
      return real.createApi(options as never);
    },
  };
});

const KEY_ID = 'test/renewal-key@1';
const NOWHERE = 'postgres://app:renewal-canary@127.0.0.1:1/none';
const settings = {
  DELEGATION_CREDENTIAL_KEY_ID: KEY_ID,
  DELEGATION_CREDENTIAL_KEYS: `${KEY_ID}:${randomBytes(32).toString('base64url')}`,
  DATABASE_URL: NOWHERE,
  DATABASE_LOOKUP_URL: NOWHERE,
  GOTRUE_URL: ISSUER,
  SERVED_HOST: 'ops.example.test',
};

beforeEach(() => {
  given.length = 0;
});

const renewalOf = (): unknown => given.at(-1)?.['renewal'];

it('with no renewal key the API is given no renewal, and with one it is', () => {
  createFunctionHandler(settings);
  expect(given).toHaveLength(1);
  expect(renewalOf()).toBeUndefined();

  createFunctionHandler({ ...settings, SESSION_RENEWAL_KEY: '' });
  expect(renewalOf()).toBeUndefined();

  createFunctionHandler({ ...settings, SESSION_RENEWAL_KEY: randomBytes(32).toString('base64') });
  expect(renewalOf()).toMatchObject({
    verify: expect.any(Function),
    refresh: expect.any(Function),
    sealer: { seal: expect.any(Function), open: expect.any(Function) },
  });
});

it('a renewal key of the wrong size stops the function, naming the setting and never its value', () => {
  for (const wrong of [randomBytes(16).toString('base64'), 'not-a-key']) {
    let problem = '';
    try {
      createFunctionHandler({ ...settings, SESSION_RENEWAL_KEY: wrong });
    } catch (error) {
      problem = (error as Error).message;
    }
    expect(problem).toContain('SESSION_RENEWAL_KEY');
    expect(problem).not.toContain(wrong);
  }
  expect(given).toHaveLength(0);
});
