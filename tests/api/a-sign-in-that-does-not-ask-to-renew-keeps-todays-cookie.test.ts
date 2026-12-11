// SPDX-License-Identifier: AGPL-3.0-only
//
// The session renewal changes nothing for a sign-in that does not ask for it.
// With the renewal switched on, a trade whose body does not say `renewable`
// (none, `{}`, anything else) gets today's cookie: its name, its `Max-Age` of
// what is left of the 12 hours, and nothing asked of the renewal. A cookie
// past the 12 hours is refused as before, and the renewal route refuses every
// cookie that is not a renewable one without asking the provider. With the
// renewal switched off, a trade that asks gets today's cookie too.
//
// The clock is frozen (only `Date`). No database and no network: the fixture
// key set, stub executors and a stub renewal that records every call.

import { randomBytes } from 'node:crypto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createApi } from '../../apps/api/app.ts';
import { RENEW_PATH } from '../../apps/api/auth/renewal.ts';
import {
  cookieNameFor,
  renewableCookieNameFor,
  renewableIdOf,
  sessionIdOf,
} from '../../apps/api/auth/session.ts';
import { createSupabaseVerifier } from '../../apps/api/auth/supabase.ts';
import {
  createRenewalSealer,
  SESSION_ABSOLUTE_SECONDS,
} from '../../packages/core-records/src/index.ts';
import { SESSION_HEADER, SESSION_PATH } from '../../packages/core-wire/src/index.ts';
import { signBearer, testSignIn } from '../support/sign-in.ts';
import { BOARD, ISSUER, SAME_ORIGIN, database } from './session-cookie.fixture.ts';

const NOW = 1_790_000_000;
const SESSION = '6f1c2b8e-3a4d-4e5f-8a9b-0c1d2e3f4a5b';

function build(renewal = true) {
  const executeRead = vi.fn(() => Promise.resolve({ ok: true as const }));
  const verify = vi.fn(() => Promise.resolve('unavailable' as const));
  const refresh = vi.fn(() => Promise.resolve({ ok: false as const, fault: 'refused' as const }));
  const api = createApi({
    database,
    verify: createSupabaseVerifier(testSignIn(ISSUER)),
    resolveBusiness: (key) => Promise.resolve(key === 'alpha' ? 'business-alpha' : undefined),
    executeRead: executeRead as never,
    executeCommand: (() => Promise.reject(new Error('no command here'))) as never,
    ...(renewal
      ? { renewal: { verify, refresh, sealer: createRenewalSealer(randomBytes(32)) } }
      : {}),
  });
  return { api, executeRead, verify, refresh };
}

/** A token of the session, first signed in at `first`. */
async function signedInAt(first: number): Promise<string> {
  return await signBearer({
    sub: 'mia',
    aud: 'authenticated',
    iss: ISSUER,
    role: 'authenticated',
    iat: NOW,
    exp: NOW + 600,
    session_id: SESSION,
    amr: [{ method: 'password', timestamp: first }],
  });
}

async function trade(api: ReturnType<typeof createApi>, token: string, body?: string) {
  return await api.request(SESSION_PATH, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${token}`,
      ...SAME_ORIGIN,
    },
    ...(body === undefined ? {} : { body }),
  });
}

async function withCookie(
  api: ReturnType<typeof createApi>,
  path: string,
  token: string,
  kind: 'ordinary' | 'renewable',
) {
  const id = kind === 'ordinary' ? sessionIdOf(token) : (renewableIdOf(token) ?? '');
  const name = kind === 'ordinary' ? cookieNameFor(id) : renewableCookieNameFor(id);
  return await api.request(path, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      cookie: `${name}=${token}`,
      [SESSION_HEADER]: id,
      ...SAME_ORIGIN,
    },
    body: '{}',
  });
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW * 1000);
});

afterEach(() => {
  vi.useRealTimers();
});

it('a trade that does not ask to renew gets today’s cookie, name and Max-Age, and asks the renewal nothing', async () => {
  const { api, verify, refresh } = build();
  const token = await signedInAt(NOW - 3 * 3600);
  const bodies = [undefined, '{}', '{"other":1}', 'not json', '[1]'];
  const answers = await Promise.all(bodies.map(async (body) => await trade(api, token, body)));
  for (const [index, answer] of answers.entries()) {
    expect(answer.status, String(bodies[index])).toBe(200);
    const cookies = answer.headers.getSetCookie();
    expect(cookies).toHaveLength(1);
    const [pair = '', ...attributes] = (cookies[0] ?? '').split(';').map((p) => p.trim());
    expect(pair.split('=')[0]).toBe(cookieNameFor(sessionIdOf(token)));
    expect(attributes.map((a) => a.toLowerCase())).toContain(
      `max-age=${String(SESSION_ABSOLUTE_SECONDS - 3 * 3600)}`,
    );
  }
  const shown = await Promise.all(answers.map(async (answer) => await answer.json()));
  for (const body of shown) expect(body).not.toHaveProperty('renewable');
  expect(verify).not.toHaveBeenCalled();
  expect(refresh).not.toHaveBeenCalled();
});

it('a session cookie one second past 12 hours is refused with the renewal switched on', async () => {
  const { api, executeRead } = build();
  const inside = await withCookie(
    api,
    BOARD,
    await signedInAt(NOW - SESSION_ABSOLUTE_SECONDS + 1),
    'ordinary',
  );
  expect(inside.status).toBe(200);
  const past = await withCookie(
    api,
    BOARD,
    await signedInAt(NOW - SESSION_ABSOLUTE_SECONDS - 1),
    'ordinary',
  );
  expect(past.status).toBe(401);
  expect(await past.json()).toMatchObject({ refused: true, code: 'AUTH_SESSION_EXPIRED' });
  expect(executeRead).toHaveBeenCalledOnce();
});

it('the renewal refuses a cookie that is not a renewable one, or none, and asks the provider nothing', async () => {
  const { api, verify, refresh } = build();
  const token = await signedInAt(NOW - 60);
  const ordinary = await withCookie(api, `/api/b/alpha${RENEW_PATH}`, token, 'ordinary');
  expect(ordinary.status).toBe(401);
  expect(await ordinary.json()).toMatchObject({ refused: true, code: 'AUTH_UNKNOWN_LOGIN' });
  expect(ordinary.headers.getSetCookie()).toEqual([]);
  const none = await api.request(`/api/b/alpha${RENEW_PATH}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...SAME_ORIGIN },
    body: '{}',
  });
  expect(none.status).toBe(401);
  expect(verify).not.toHaveBeenCalled();
  expect(refresh).not.toHaveBeenCalled();
});

it('the renewal refuses a request from another site before it reads any cookie', async () => {
  const { api, verify } = build();
  const token = await signedInAt(NOW - 60);
  const id = renewableIdOf(token) ?? '';
  const answer = await api.request(`/api/b/alpha${RENEW_PATH}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      cookie: `${renewableCookieNameFor(id)}=${token}`,
      [SESSION_HEADER]: id,
      'sec-fetch-site': 'cross-site',
    },
    body: '{}',
  });
  expect(answer.status).toBeGreaterThanOrEqual(400);
  expect(verify).not.toHaveBeenCalled();
});

it('with the renewal switched off, a trade asking to renew gets today’s cookie and the renewal is unavailable', async () => {
  const { api } = build(false);
  const token = await signedInAt(NOW - 3 * 3600);
  const answer = await trade(api, token, JSON.stringify({ renewable: true, businessKey: 'alpha' }));
  expect(answer.status).toBe(200);
  const [cookie = ''] = answer.headers.getSetCookie();
  expect(cookie.split('=')[0]).toBe(cookieNameFor(sessionIdOf(token)));
  expect(cookie.toLowerCase()).toContain(`max-age=${String(SESSION_ABSOLUTE_SECONDS - 3 * 3600)}`);
  const renewal = await withCookie(api, `/api/b/alpha${RENEW_PATH}`, token, 'renewable');
  expect(renewal.status).toBe(503);
});

it('a malformed ask to renew is refused and sets no cookie', async () => {
  const { api, refresh } = build();
  const token = await signedInAt(NOW - 60);
  const asks = [
    { renewable: false },
    { renewable: true },
    { renewable: true, businessKey: '' },
    { renewable: true, businessKey: 'alpha', other: 1 },
    { renewable: true, businessKey: 'alpha', refreshToken: 5 },
    { renewable: true, businessKey: 'alpha', refreshToken: 'x'.repeat(513) },
    { renewable: true, businessKey: 'alpha', refreshToken: '€'.repeat(200) },
    { renewable: true, businessKey: 'alpha', refreshToken: 'kept refresh' },
  ];
  const answers = await Promise.all(
    asks.map(async (body) => await trade(api, token, JSON.stringify(body))),
  );
  const shown = await Promise.all(answers.map(async (answer) => await answer.json()));
  for (const [index, answer] of answers.entries()) {
    expect(answer.status, JSON.stringify(asks[index])).toBe(400);
    expect(shown[index]).toMatchObject({ refused: true, code: 'COMMAND_BODY_INVALID' });
    expect(answer.headers.getSetCookie()).toEqual([]);
  }
  expect(refresh).not.toHaveBeenCalled();
});
