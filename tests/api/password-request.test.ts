// SPDX-License-Identifier: AGPL-3.0-only
import { expect, it } from 'vitest';
import { Hono } from 'hono';
import { mountPasswordRequest } from '../../apps/api/password-request.ts';
import type { Database } from '../../packages/core-records/src/index.ts';

it('accepts an unknown address without returning an account fact or credential', async () => {
  const app = new Hono();
  const database = { withBusiness: async () => await Promise.resolve([]) } as unknown as Database;
  mountPasswordRequest(
    app,
    database,
    async () => await Promise.resolve(['00000000-0000-0000-0000-000000000001']),
  );
  const answer = await app.request('/api/password/request', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{"email":"unknown@example.test"}',
  });
  expect(answer.status).toBe(200);
  expect(await answer.json()).toEqual({ requested: true });
  expect(answer.headers.get('set-cookie')).toBeNull();
  expect(answer.headers.get('cache-control')).toBe('no-store');
});

it('rejects extra fields, a malformed email and an oversized body before business lookup', async () => {
  const app = new Hono();
  let looked = 0;
  mountPasswordRequest(app, {} as Database, async () => {
    looked++;
    return await Promise.resolve([]);
  });
  for (const body of [
    '{"email":"x@example.test","redirect":"https://elsewhere.test"}',
    '{"email":"bad"}',
    '{"email":false}',
  ]) {
    // oxlint-disable-next-line no-await-in-loop -- independent malformed requests
    const response = await app.request('/api/password/request', { method: 'POST', body });
    expect(response.status).toBe(400);
  }
  expect(
    (await app.request('/api/password/request', { method: 'POST', body: 'x'.repeat(1100) })).status,
  ).toBe(413);
  expect(looked).toBe(0);
});
