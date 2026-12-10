// SPDX-License-Identifier: AGPL-3.0-only
//
// The provider's refresh grant, as the renewal reads its answer: only a 400
// (the refresh token spent, revoked or unknown) is a refusal, which ends the
// session. A rate limit, a refused project key or any other status is a fault
// with no answer to judge: the renewal answers 503 and ends nothing, so a
// provider outage never signs people out in bulk.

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
