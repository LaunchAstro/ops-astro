// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest';
import { Hono } from 'hono';
import { mountPasswordRequest } from '../../apps/api/password-request.ts';
import { requestPasswordReset } from '../../packages/core-custody/src/password-reset-request.ts';
import { useCloudMailWorld, w, noDatabase } from './cloud-mail-world.ts';
import { teamAccepted, made, type Accepted } from './first-password-world.ts';

useCloudMailWorld();
async function requests(login: Accepted): Promise<number> {
  const rows = await w.db.admin.execute<{ n: number }>(
    'select count(*)::int as n from password_reset_requests where login_id = $1',
    [login.login],
  );
  return rows[0]?.n ?? 0;
}
function route(): Hono {
  const app = new Hono();
  mountPasswordRequest(app, w.db.app, async () => await Promise.resolve([w.alpha, w.bravo]));
  return app;
}
async function ask(app: Hono, email: string): Promise<Response> {
  return await app.request('/api/password/request', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email }),
  });
}

describe.skipIf(noDatabase)('password reset requests', () => {
  it('answers a mapped address and unknown address with the same status and body', async () => {
    const login = await teamAccepted();
    await made(login);
    const app = route();
    const known = await ask(app, login.address);
    const unknown = await ask(app, 'unmapped@example.test');
    expect(known.status).toBe(200);
    expect(unknown.status).toBe(200);
    expect(await known.json()).toEqual(await unknown.json());
    expect(await requests(login)).toBe(1);
  });
  it('coalesces simultaneous requests for one login without issuing a token in the API', async () => {
    const login = await teamAccepted();
    await made(login);
    await Promise.all(
      Array.from(
        { length: 4 },
        async () => await requestPasswordReset(w.db.app, [w.alpha, w.bravo], login.address),
      ),
    );
    expect(await requests(login)).toBe(1);
    const tokens = await w.db.admin.execute(
      'select id from password_reset_tokens where login_id = $1 and link_id is null',
      [login.login],
    );
    expect(tokens).toHaveLength(0);
  });
  it('does not request a reset for an unmapped login or an unconfirmed address', async () => {
    const login = await teamAccepted();
    await made(login);
    await w.db.admin.execute(
      'update person_logins set active = false, deactivated_at = now() where login_id = $1',
      [login.login],
    );
    await requestPasswordReset(w.db.app, [w.alpha, w.bravo], login.address);
    expect(await requests(login)).toBe(0);
  });
  it('refuses malformed and oversized bodies before querying a business', async () => {
    const app = route();
    expect(
      (await app.request('/api/password/request', { method: 'POST', body: '{"email":17}' })).status,
    ).toBe(400);
    expect((await ask(app, 'x'.repeat(1100))).status).toBe(413);
  });
});
