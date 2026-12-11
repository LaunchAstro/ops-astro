// SPDX-License-Identifier: AGPL-3.0-only
//
// The provider's refresh grant, as the renewal reads its answer: only a 400
// (the refresh token spent, revoked or unknown) is a refusal, which ends the
// session. A rate limit, a refused project key or any other status is a fault
// with no answer to judge: the renewal answers 503 and ends nothing, so a
// provider outage never signs people out in bulk. An answer whose tokens are
// not printable ASCII within the kept row's limits is malformed, so nothing
// tries to keep it.

import { expect, it } from 'vitest';
import { createGoTrueRefresh } from '../../apps/api/auth/refresh.ts';

/** The grant against a provider stand-in that answers `status` and `body`. */
function grantAnswering(status: number, body: string): ReturnType<typeof createGoTrueRefresh> {
  return createGoTrueRefresh({
    baseUrl: 'https://provider.example.test/auth/v1/',
    fetch: async () => await Promise.resolve(new Response(body, { status })),
  });
}

const REFUSAL = JSON.stringify({ error_code: 'refresh_token_not_found' });

it('a 400 from the provider is a refused refresh token', async () => {
  expect(await grantAnswering(400, REFUSAL)('kept-refresh')).toEqual({
    ok: false,
    fault: 'refused',
  });
});

it.each([401, 403, 404, 408, 422, 429, 500, 502, 503])(
  'a %i from the provider is no answer to judge, not a refusal',
  async (status) => {
    expect(await grantAnswering(status, REFUSAL)('kept-refresh')).toEqual({
      ok: false,
      fault: 'unreachable',
    });
  },
);

/** A 200 answer carrying `access` and `refresh`. */
const answerWith = (access: string, refresh: string): string =>
  JSON.stringify({ access_token: access, refresh_token: refresh, expires_in: 3600 });

it.each([
  ['a refresh token of 512 euro signs', 'head.body.sig', '€'.repeat(512)],
  ['a refresh token with a space', 'head.body.sig', 'next refresh'],
  ['an access token past 8192 bytes', `head.body.${'é'.repeat(4097)}`, 'next-refresh'],
])('an answer with %s is malformed', async (_name, access, refresh) => {
  expect(await grantAnswering(200, answerWith(access, refresh))('kept-refresh')).toEqual({
    ok: false,
    fault: 'malformed',
  });
});

it('an answer of printable ASCII tokens within the limits is the next pair', async () => {
  const refresh = 'r'.repeat(512);
  expect(await grantAnswering(200, answerWith('head.body.sig', refresh))('kept-refresh')).toEqual({
    ok: true,
    value: { accessToken: 'head.body.sig', refreshToken: refresh, expiresIn: 3600 },
  });
});

it('the grant sends the refresh token in the body alone, with no bearer, to the token address', async () => {
  const sent: { readonly url: string; readonly init: RequestInit | undefined }[] = [];
  const grant = createGoTrueRefresh({
    baseUrl: 'https://provider.example.test/auth/v1/',
    projectKey: 'project-key',
    fetch: async (url, init) => {
      sent.push({ url: String(url), init });
      return await Promise.resolve(new Response(REFUSAL, { status: 400 }));
    },
  });
  expect(await grant('kept-refresh')).toEqual({ ok: false, fault: 'refused' });
  expect(sent).toHaveLength(1);
  const [{ url, init } = { url: '', init: undefined }] = sent;
  expect(url).toBe('https://provider.example.test/auth/v1/token?grant_type=refresh_token');
  expect(init?.method).toBe('POST');
  expect(init?.redirect).toBe('error');
  expect(init?.body).toBe(JSON.stringify({ refresh_token: 'kept-refresh' }));
  const headers = new Headers(init?.headers);
  expect(headers.has('authorization')).toBe(false);
  expect(headers.get('apikey')).toBe('project-key');
});
