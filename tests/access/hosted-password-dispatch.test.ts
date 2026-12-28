// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant isolation: Hosted password dispatch requires an unclaimed receipt spent by the API in the last minute, with races and lost answers consuming it once.
/* eslint-disable max-lines-per-function -- complete behavioural cases share one fixture */
import { randomBytes, randomUUID } from 'node:crypto';
import { Hono } from 'hono';
import { connect } from '../../packages/core-records/src/index.ts';
import { describe, expect, it } from 'vitest';
import { mountPasswordSet } from '../../apps/api/password-set.ts';
import { runAuthAdmin } from '../../apps/auth-admin/run.ts';
import type { AuthAdminRequest } from '../../apps/auth-admin/protocol.ts';
import { noDatabase, useClientLoginWorld, w } from './c39-c-world.ts';
import {
  made,
  maker,
  pass,
  teamAccepted,
  workerOf,
  mailedLinkIn,
  heardFor,
} from './first-password-world.ts';

useClientLoginWorld();
const password = randomBytes(24).toString('base64url');

async function link() {
  const worker = await workerOf();
  await pass(worker);
  const accepted = await teamAccepted();
  await made(accepted);
  const from = w.provider.received.length;
  await pass(worker);
  const token = mailedLinkIn(heardFor(accepted.address, from)[0]).token;
  const [row] = await w.db.admin.execute<{ id: string }>(
    'select id from password_reset_tokens where login_id = $1',
    [accepted.login],
  );
  return { accepted, token, id: row?.id ?? '' };
}

function route(
  dispatchPassword: NonNullable<Parameters<typeof mountPasswordSet>[2]['dispatchPassword']>,
) {
  const app = new Hono();
  mountPasswordSet(app, w.db.app, {
    businesses: async () => await Promise.resolve([w.alpha, w.bravo]),
    dispatchPassword,
  });
  return async (token: string) =>
    await app.request('/api/password/set', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ token, password }),
    });
}

describe.skipIf(noDatabase)('the hosted first-password dispatch receipt', () => {
  it('refuses an unspent token, wrong business and guessed token without calling the provider', async () => {
    const { token, id } = await link();
    let calls = 0;
    const deps = {
      database: w.db.app,
      provider: maker().provider,
      setPassword: async () => {
        calls += 1;
        return await Promise.resolve('set' as const);
      },
    };
    for (const request of [
      { job: 'password' as const, business: w.alpha, id, token, password },
      { job: 'password' as const, business: w.bravo, id, token, password },
      { job: 'password' as const, business: w.alpha, id: randomUUID(), token, password },
    ])
      // eslint-disable-next-line no-await-in-loop -- each request is refused separately
      expect(await runAuthAdmin(deps, request)).toStrictEqual({ ok: false, code: 'REFUSED' });
    expect(calls).toBe(0);
  });

  it('dispatches once when two requests race the same spent receipt and never replays a lost answer', async () => {
    const { token, accepted } = await link();
    let calls = 0;
    let captured: AuthAdminRequest | undefined;
    const edge = connect(w.db.appUrl, { source: 'runtime', max: 2 });
    try {
      const deps = {
        database: edge,
        provider: maker().provider,
        setPassword: async (subject: string, _password: string, deadlineAt: number) => {
          expect(deadlineAt).toBeGreaterThan(Date.now());
          expect(deadlineAt).toBeLessThanOrEqual(Date.now() + 60_000);
          expect(subject === accepted.subject).toBe(true);
          calls += 1;
          return await Promise.resolve('set' as const);
        },
      };
      const set = route(async (request) => {
        captured = { job: 'password', ...request };
        const answers = await Promise.all([
          runAuthAdmin(deps, captured),
          runAuthAdmin(deps, captured),
        ]);
        expect(answers.filter((answer) => answer.ok)).toHaveLength(1);
        // The provider completed but the API lost the answer.
        return 'fault';
      });
      expect((await set(token)).status).toBe(503);
      expect(calls).toBe(1);
      expect(captured).toBeDefined();
      expect(await runAuthAdmin(deps, captured as AuthAdminRequest)).toStrictEqual({
        ok: false,
        code: 'REFUSED',
      });
      expect((await set(token)).status).toBe(401);
      expect(calls).toBe(1);
    } finally {
      await edge.close();
    }
  });

  it('refuses a receipt delayed past the last minute and leaves it unable to set a password', async () => {
    const { token } = await link();
    let calls = 0;
    const set = route(async (request) => {
      await w.db.admin.execute(
        "update password_reset_tokens set spent_at = spent_at - interval '2 minutes' where id = $1",
        [request.id],
      );
      const answer = await runAuthAdmin(
        {
          database: w.db.app,
          provider: maker().provider,
          setPassword: async () => {
            calls += 1;
            return await Promise.resolve('set' as const);
          },
        },
        { job: 'password', ...request },
      );
      expect(answer).toStrictEqual({ ok: false, code: 'REFUSED' });
      return 'fault';
    });
    expect((await set(token)).status).toBe(503);
    expect(calls).toBe(0);
  });
});
