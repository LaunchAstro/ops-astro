// SPDX-License-Identifier: AGPL-3.0-only
/* eslint-disable max-lines-per-function -- complete behavioural cases share one fixture */
import { randomBytes, randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { createAuthAdminHandler } from '../../apps/auth-admin/handler.ts';
import { createAuthAdminClient } from '../../apps/api/auth-admin-client.ts';
import { providerPassword } from '../../apps/auth-admin/password.ts';

const business = randomUUID();
const id = randomUUID();
const secret = randomBytes(32).toString('base64url');
const password = randomBytes(24).toString('base64url');
const token = randomBytes(32).toString('base64url');
const request = (body: unknown, authorised = true) =>
  new Request('https://project.supabase.co/functions/v1/auth-admin', {
    method: 'POST',
    headers: { authorization: authorised ? `Bearer ${secret}` : 'Bearer invalid' },
    body: JSON.stringify(body),
  });

describe('the hosted login administrator boundary', () => {
  it('admits only its exact recorded-job shapes with the caller secret', async () => {
    const run = vi.fn(() => Promise.resolve({ ok: true as const, value: 'done' as const }));
    const serve = createAuthAdminHandler({ secret, run });
    for (const job of ['provision', 'ban', 'factor']) {
      // eslint-disable-next-line no-await-in-loop -- each case checks its own boundary result
      expect((await serve(request({ job, business, id }))).status).toBe(200);
    }
    expect((await serve(request({ job: 'password', business, id, token, password }))).status).toBe(
      200,
    );
    expect(run).toHaveBeenCalledTimes(4);
  });

  it('refuses arbitrary identities, extra fields, unspent-token shapes and missing authority before touching a job', async () => {
    const run = vi.fn(() => Promise.resolve({ ok: true as const, value: 'done' as const }));
    const serve = createAuthAdminHandler({ secret, run });
    const valid = { job: 'password', business, id, token, password };
    for (const body of [
      { job: 'delete', business, id },
      { job: 'provision', business, id, email: 'nobody@example.test' },
      { ...valid, subject: randomUUID() },
      { ...valid, token: '' },
      { ...valid, password: 'short' },
      { ...valid, id: '../users' },
      { ...valid, business: '' },
      { ...valid, password: 'x'.repeat(2048) },
    ])
      // eslint-disable-next-line no-await-in-loop -- each case checks its own boundary result
      expect((await serve(request(body))).status).toBeGreaterThanOrEqual(400);
    expect((await serve(request(valid, false))).status).toBe(401);
    expect(run).not.toHaveBeenCalled();
  });

  it('withholds passwords, caller keys and provider errors from every answer', async () => {
    const serve = createAuthAdminHandler({
      secret,
      run: () => Promise.reject(new Error(`${secret}:${password}`)),
    });
    const response = await serve(request({ job: 'password', business, id, token, password }));
    const text = await response.text();
    expect(response.status).toBe(503);
    expect(text.includes(password) || text.includes(secret) || text.includes(token)).toBe(false);
    expect(response.headers.get('cache-control')).toBe('private, no-store');
  });

  it('uses only the issuer function endpoint and refuses redirected or malformed answers without retry', async () => {
    const send = vi.fn<typeof fetch>(() =>
      Promise.resolve(Response.json({ ok: true, value: 'done', leaked: password })),
    );
    const call = createAuthAdminClient('https://project.supabase.co/auth/v1', secret, send);
    expect(await call({ job: 'password', business, id, token, password })).toStrictEqual({
      ok: false,
      code: 'UNAVAILABLE',
    });
    expect(send).toHaveBeenCalledTimes(1);
    expect(String(send.mock.calls[0]?.[0])).toBe(
      'https://project.supabase.co/functions/v1/auth-admin',
    );
    expect(send.mock.calls[0]?.[1]?.redirect).toBe('error');
    for (const issuer of [
      'http://remote.test/auth/v1',
      'https://project.supabase.co/wrong',
      'https://name:pass@example.test/auth/v1',
    ]) {
      expect(() => createAuthAdminClient(issuer, secret, send)).toThrow(/GOTRUE_URL/u);
    }
  });

  it('preserves an authenticated refusal so the API can reject the spent link', async () => {
    const send = vi.fn<typeof fetch>(() =>
      Promise.resolve(Response.json({ ok: false, code: 'REFUSED' }, { status: 403 })),
    );
    const client = createAuthAdminClient('https://project.example.test/auth/v1', secret, send);
    expect(await client({ job: 'password', business, id, token, password })).toEqual({
      ok: false,
      code: 'REFUSED',
    });
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('asks the provider to change the bound user password alone and never returns its response body', async () => {
    const send = vi.fn<typeof fetch>(() => Promise.resolve(Response.json({ id })));
    const set = providerPassword('https://project.supabase.co/auth/v1', secret, send);
    expect(await set(id, password, Date.now() + 30_000)).toBe('set');
    const args = send.mock.calls[0];
    expect(String(args?.[0])).toBe(`https://project.supabase.co/auth/v1/admin/users/${id}`);
    expect(args?.[1]?.redirect).toBe('error');
    expect(Object.keys(JSON.parse(String(args?.[1]?.body)) as object)).toStrictEqual(['password']);
    send.mockResolvedValueOnce(Response.json({ id, metadata: password }));
    expect(await set(id, password, Date.now() + 30_000)).toBe('fault');
  });

  it.each([
    { how: 'is its role', chosen: 'authenticated', extra: {}, set: 'set' },
    { how: 'is part of its role', chosen: 'uthenticated', extra: {}, set: 'set' },
    { how: 'is the own address', chosen: 'person@example.test', extra: {}, set: 'set' },
    {
      how: 'is under another name',
      chosen: 'authenticated',
      extra: { note: 'authenticated' },
      set: 'fault',
    },
    {
      how: 'is nested under an ordinary name',
      chosen: 'authenticated',
      extra: { user_metadata: { email: 'authenticated' } },
      set: 'fault',
    },
  ])('answers $set when the password $how in the user object', async (one) => {
    const email = 'person@example.test';
    const user = { id, aud: 'authenticated', role: 'authenticated', email };
    const identities = [{ provider: 'email', identity_data: { email, sub: id } }];
    const set = providerPassword('https://project.example.test/auth/v1', secret, () =>
      Promise.resolve(Response.json({ ...user, identities, ...one.extra })),
    );
    expect(await set(id, one.chosen, Date.now() + 30_000)).toBe(one.set);
  });

  it('does not send a password after its recorded dispatch deadline', async () => {
    const send = vi.fn<typeof fetch>(() => Promise.resolve(Response.json({ id })));
    const set = providerPassword('https://project.example.test/auth/v1', secret, send);
    expect(await set(id, password, Date.now() - 1)).toBe('fault');
    expect(send).not.toHaveBeenCalled();
  });

  it.each([Infinity, -Infinity, NaN])(
    'refuses a nonfinite provider deadline',
    async (deadlineAt) => {
      const send = vi.fn<typeof fetch>(() => Promise.resolve(Response.json({ id })));
      const set = providerPassword('https://project.example.test/auth/v1', secret, send);
      expect(await set(id, password, deadlineAt)).toBe('fault');
      expect(send).not.toHaveBeenCalled();
    },
  );

  it('ends a pending provider call at the earlier recorded deadline', async () => {
    vi.useFakeTimers();
    try {
      const send = vi.fn<typeof fetch>(() => new Promise(() => {}));
      const set = providerPassword('https://project.example.test/auth/v1', secret, send);
      const pending = set(id, password, Date.now() + 500);
      await vi.advanceTimersByTimeAsync(500);
      expect(await pending).toBe('fault');
      expect(send.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('bounds a hung provider even when its transport ignores abort', async () => {
    vi.useFakeTimers();
    try {
      const send = vi.fn<typeof fetch>(() => new Promise(() => {}));
      const set = providerPassword('https://project.example.test/auth/v1', secret, send);
      const pending = set(id, password, Date.now() + 30_000);
      await vi.advanceTimersByTimeAsync(10_000);
      expect(await pending).toBe('fault');
      expect(send.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
      expect(send).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    () => Response.json({ id: randomUUID() }),
    () => new Response('not JSON'),
    () => new Response('x'.repeat(16 * 1024 + 1)),
    () => Response.json({ id, metadata: password }, { status: 500 }),
  ])('refuses a wrong, malformed, oversized or failed provider answer', async (reply) => {
    const set = providerPassword('https://project.example.test/auth/v1', secret, () =>
      Promise.resolve(reply()),
    );
    expect(await set(id, password, Date.now() + 30_000)).toBe('fault');
  });
});
