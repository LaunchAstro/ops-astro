// SPDX-License-Identifier: AGPL-3.0-only
/* eslint-disable max-lines-per-function -- the suite keeps each public-request scenario together */
import { describe, expect, it } from 'vitest';
import { Hono } from 'hono';
import { connect, lockLoginFactors } from '../../packages/core-records/src/index.ts';
import { mountPasswordRequest } from '../../apps/api/password-request.ts';
import { requestPasswordReset } from '../../packages/core-custody/src/password-reset-request.ts';
import { useCloudMailWorld, w, noDatabase } from './cloud-mail-world.ts';
import { ADVISORY, meetAtLock } from '../support/at-once.ts';
import { hold } from '../support/lock-waits.ts';
import { enrol } from '../commands/fixture.ts';
import { insertIdentifier } from '../identity/fixture.ts';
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
    // Four connections, all seen waiting at the login's own key before any may write.
    const callers = Array.from({ length: 4 }, () => connect(w.db.appUrl));
    try {
      const key = await hold(w.db.appUrl, login.business, async (tx) => {
        await lockLoginFactors(tx, login.subject);
      });
      await meetAtLock(
        w.db.admin,
        [key],
        ADVISORY,
        callers.map(
          (database) => async () =>
            await requestPasswordReset(database, [w.alpha, w.bravo], login.address),
        ),
      );
    } finally {
      await Promise.all(callers.map(async (database) => await database.close()));
    }
    expect(await requests(login)).toBe(1);
    const tokens = await w.db.admin.execute(
      'select id from password_reset_tokens where login_id = $1 and link_id is null',
      [login.login],
    );
    expect(tokens).toHaveLength(0);
  });
  it('does not request a reset for an unmapped login', async () => {
    const login = await teamAccepted();
    await made(login);
    await w.db.admin.execute(
      'update person_logins set active = false, deactivated_at = now() where login_id = $1',
      [login.login],
    );
    await requestPasswordReset(w.db.app, [w.alpha, w.bravo], login.address);
    expect(await requests(login)).toBe(0);
  });
  it('uses one confirmed legacy login address and refuses aliases or unconfirmed addresses', async () => {
    const member = await enrol(w.db.app, w.alpha, 'legacy-recovery');
    const address = 'legacy-recovery@example.test';
    const id = await w.db.app.withBusiness(
      w.alpha,
      async (tx) => await insertIdentifier(tx, member.personId, address),
    );
    await requestPasswordReset(w.db.app, [w.alpha, w.bravo], address);
    const count = async () =>
      (
        await w.db.admin.execute<{ n: number }>(
          'select count(*)::int as n from password_reset_requests r join person_logins m on m.business_id = r.business_id and m.login_id = r.login_id where m.person_id = $1',
          [member.personId],
        )
      )[0]?.n;
    expect(await count()).toBe(0);
    await w.db.admin.execute(
      "update person_identifiers set review_state = 'confirmed' where id = $1",
      [id],
    );
    await requestPasswordReset(w.db.app, [w.alpha, w.bravo], address);
    expect(await count()).toBe(1);
    const second = await enrol(w.db.app, w.alpha, 'ambiguous-recovery');
    await w.db.app.withBusiness(w.alpha, async (tx) => {
      await insertIdentifier(tx, second.personId, 'alias-one@example.test');
      await insertIdentifier(tx, second.personId, 'alias-two@example.test');
    });
    await w.db.admin.execute(
      "update person_identifiers set review_state = 'confirmed' where person_id = $1",
      [second.personId],
    );
    await requestPasswordReset(w.db.app, [w.alpha, w.bravo], 'alias-one@example.test');
    expect(
      await w.db.admin.execute(
        'select r.login_id from password_reset_requests r join person_logins m on m.business_id = r.business_id and m.login_id = r.login_id where m.person_id = $1',
        [second.personId],
      ),
    ).toEqual([]);
  });
  it('refuses malformed and oversized bodies before querying a business', async () => {
    const app = route();
    expect(
      (await app.request('/api/password/request', { method: 'POST', body: '{"email":17}' })).status,
    ).toBe(400);
    expect((await ask(app, 'x'.repeat(1100))).status).toBe(413);
  });
});
