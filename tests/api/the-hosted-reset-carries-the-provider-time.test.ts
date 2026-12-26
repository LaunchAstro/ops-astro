// SPDX-License-Identifier: AGPL-3.0-only
//
// #1042 on the hosted path: the login administrator reads when the provider set
// the password (`updated_at`) and passes it to the API in a header, so the two
// deploy in either order. A time that cannot be read is dropped, never
// trusted: the reset then fails safe (`a-reset-settles-in-the-provider-time.test.ts`).
import { randomBytes, randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { createAuthAdminClient } from '../../apps/api/auth-admin-client.ts';
import { hostedAuth } from '../../apps/api/hosted-auth.ts';
import { createAuthAdminHandler } from '../../apps/auth-admin/handler.ts';
import { providerPassword } from '../../apps/auth-admin/password.ts';
import { PROVIDER_TIME_HEADER, type AuthAdminAnswer } from '../../apps/auth-admin/protocol.ts';
import type { AdminConnection, Database } from '../../packages/core-records/src/index.ts';
import type { PasswordHeard } from '../../packages/core-custody/src/broker-login-password.ts';

const business = randomUUID();
const id = randomUUID();
const secret = randomBytes(32).toString('base64url');
const password = randomBytes(24).toString('base64url');
const token = randomBytes(32).toString('base64url');
const ISSUER = 'https://project.supabase.co/auth/v1';
const AT = '2026-12-22T04:20:01.123456Z';
const request = { job: 'password', business, id, token, password } as const;

/** What the provider password call heard from one provider answer body. */
async function heardFrom(body: Record<string, unknown>) {
  const send = vi.fn<typeof fetch>(() => Promise.resolve(Response.json(body)));
  const heard: PasswordHeard = {};
  const set = await providerPassword(ISSUER, secret, send)(
    id,
    password,
    Date.now() + 30_000,
    heard,
  );
  return { set, providerAt: heard.providerAt?.toISOString() };
}

/** What the API's client makes of the login administrator's answer `result`, and its body. */
async function clientReads(result: AuthAdminAnswer) {
  const serve = createAuthAdminHandler({ secret, run: () => Promise.resolve(result) });
  let sent: unknown;
  const send: typeof fetch = async (url, init) => {
    const response = await serve(new Request(url as URL, { ...init, redirect: 'follow' }));
    sent = await response.clone().json();
    return response;
  };
  const read = await createAuthAdminClient(ISSUER, secret, send)(request);
  return { read, sent };
}

/** The provider time the hosted reset hears from an answer whose header says `at`. */
async function hostedHears(at?: string) {
  vi.stubGlobal('fetch', () =>
    Promise.resolve(
      Response.json(
        { ok: true, value: 'done' },
        at === undefined ? {} : { headers: { [PROVIDER_TIME_HEADER]: at } },
      ),
    ),
  );
  try {
    const settings = {
      PASSWORD_SET: 'on',
      AUTH_ADMIN_SECRET: secret,
      GOTRUE_URL: ISSUER,
      RECOVERY_BUSINESS_KEYS: 'alpha',
    };
    const hosted = hostedAuth(settings, {} as Database, {} as AdminConnection);
    const heard: PasswordHeard = {};
    const set = await hosted.passwordSet?.dispatchPassword?.(
      { business, id, token, password },
      heard,
    );
    return { set, providerAt: heard.providerAt?.toISOString() };
  } finally {
    vi.unstubAllGlobals();
  }
}

describe('the provider time on the hosted reset path', () => {
  it("reads the provider's updated_at from its answer, with microseconds", async () => {
    expect(await heardFrom({ id, updated_at: AT })).toStrictEqual({
      set: 'set',
      providerAt: '2026-12-22T04:20:01.123Z',
    });
  });

  it.each([
    {},
    { updated_at: 'not a time' },
    { updated_at: 12_345 },
    { updated_at: null },
    { updated_at: '2026-12-22T04:20:01' },
    { updated_at: '+275760-09-13T00:00:00Z' },
    { updated_at: '0000-01-01T00:00:00Z' },
    { updated_at: '9999-12-31T23:59:59Z' },
  ])('a set answer without a readable time is still set, and tells no time (%o)', async (extra) => {
    expect(await heardFrom({ id, ...extra })).toStrictEqual({ set: 'set', providerAt: undefined });
  });

  it('the time travels in a header and the body stays as an API from before it reads it', async () => {
    const body = { ok: true, value: 'done' } as const;
    expect(await clientReads({ ...body, at: AT })).toStrictEqual({
      read: { ...body, at: AT },
      sent: body,
    });
    expect(await clientReads(body)).toStrictEqual({ read: body, sent: body });
  });

  it('the hosted reset hears a readable time and drops any other', async () => {
    expect(await hostedHears(AT)).toStrictEqual({
      set: 'set',
      providerAt: '2026-12-22T04:20:01.123Z',
    });
    expect(await hostedHears('not a time')).toStrictEqual({ set: 'set', providerAt: undefined });
    expect(await hostedHears()).toStrictEqual({ set: 'set', providerAt: undefined });
  });
});
