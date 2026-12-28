// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant isolation: Separate connections prove reader/binding/grant-revocation order, session ending on both sides of the audit-chain hold, and bearer expiry; no timeout counts as successful proof and no refused binding or audit commits.

import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  advisoryLock,
  connect,
  isBusinessId,
  lockAccess,
  type TenantQuery,
} from '../../packages/core-records/src/index.ts';
import { endOwnSession } from '../../packages/core-records/src/identity/sessions.ts';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import { signBearer } from '../support/sign-in.ts';
import { agentOf, makeWorld, type World } from './agent-login.fixture.ts';
import {
  bindingAudit,
  bindingOf,
  bindArgs,
  latch,
  runBinding,
} from './agent-model-binding.fixture.ts';

await import(new URL('../support/pooler-at-loopback.mjs', import.meta.url).href);
Reflect.set(globalThis, Symbol.for('ops-astro.test.plaintext-at-loopback'), true);
const serverUrl = databaseUrlFromEnvironment();
let world: World;

async function waiting(count = 1): Promise<void> {
  for (let i = 0; i < 100; i += 1) {
    // oxlint-disable-next-line no-await-in-loop -- observe separate connections waiting on their locks
    const [row] = await world.db.admin.execute<{ n: number }>(
      `select count(*)::int as n from pg_locks where locktype = 'advisory' and not granted
         and database = (select oid from pg_database where datname = current_database())`,
    );
    if ((row?.n ?? 0) >= count) return;
    // oxlint-disable-next-line no-await-in-loop -- short bounded polling, not proof by elapsed time
    await delay(10);
  }
  throw new Error('the expected independent connection did not wait');
}

async function transaction<T>(body: (tx: TenantQuery) => Promise<T>): Promise<T> {
  if (!isBusinessId(world.alpha)) throw new Error('invalid fixture business');
  const url = new URL(world.env['DATABASE_URL'] ?? '');
  url.searchParams.set('sslmode', 'disable');
  const connection = connect(url.toString(), { source: 'harness' });
  try {
    return await connection.withBusiness(world.alpha, body, { deadline: Date.now() + 5000 });
  } finally {
    await connection.close();
  }
}

async function revoke(tx: TenantQuery): Promise<void> {
  await lockAccess(tx);
  await tx.query(
    "update public.grants set revoked_at = clock_timestamp() where business_id = $1 and subject_id = $2 and collection = 'operations'",
    [world.alpha, world.operatorPerson],
  );
}

async function restoreGrant(): Promise<void> {
  await world.db.admin.execute(
    "update public.grants set revoked_at = null, expires_at = null where business_id = $1 and subject_id = $2 and collection = 'operations'",
    [world.alpha, world.operatorPerson],
  );
}

const originalClaims = (): Record<string, unknown> =>
  JSON.parse(
    Buffer.from(world.env['OPS_ASTRO_TOKEN']!.split('.')[1]!, 'base64url').toString(),
  ) as Record<string, unknown>;

// eslint-disable-next-line max-lines-per-function -- each schedule exercises the same operator and independent database connections
describe.skipIf(serverUrl === undefined)('operator binding lock schedules', () => {
  beforeAll(async () => {
    world = await makeWorld(serverUrl ?? '');
  }, 60_000);
  afterAll(async () => await world?.close());

  it('an in-flight reader, the binding writer and grant revocation finish without a lock cycle', async () => {
    const agent = await agentOf(world);
    const held = latch();
    const release = latch();
    const reader = transaction(async (tx) => {
      await lockAccess(tx, 'shared');
      await advisoryLock(tx, `agent-model-binding:${world.alpha}:${agent}`, 'shared');
      held.release();
      await release.promise;
    });
    await held.promise;
    const binding = runBinding(world, bindArgs(agent));
    let revocation: Promise<void> | undefined;
    try {
      await waiting();
      revocation = transaction(revoke);
      await waiting(2);
      release.release();
      const [result] = await Promise.all([binding, reader, revocation]);
      expect(result.status, result.printed).toBe(0);
      expect(await bindingOf(world, agent)).toEqual([
        { provider: 'claude', operator_person_id: world.operatorPerson },
      ]);
      expect(await bindingAudit(world, agent)).toHaveLength(1);
    } finally {
      release.release();
      await Promise.allSettled([binding, reader, revocation]);
      await restoreGrant();
    }
  });

  it('a grant revocation ahead of the binding refuses it without an audit or state change', async () => {
    const agent = await agentOf(world);
    const held = latch();
    const release = latch();
    const revocation = transaction(async (tx) => {
      await revoke(tx);
      held.release();
      await release.promise;
    });
    await held.promise;
    const binding = runBinding(world, bindArgs(agent));
    try {
      await waiting();
      release.release();
      const [result] = await Promise.all([binding, revocation]);
      expect(result.status).toBe(1);
      expect(await bindingOf(world, agent)).toEqual([]);
      expect(await bindingAudit(world, agent)).toEqual([]);
    } finally {
      release.release();
      await Promise.allSettled([binding, revocation]);
      await restoreGrant();
    }
  });

  it('a binding admitted first finishes before a reader and operator grant revocation', async () => {
    const agent = await agentOf(world);
    const held = latch();
    const release = latch();
    const binding = runBinding(world, bindArgs(agent), {
      at: async (point) => {
        if (point === 'authority-held') {
          held.release();
          await release.promise;
        }
      },
    });
    await held.promise;
    const reader = transaction(async (tx) => {
      await lockAccess(tx, 'shared');
      await advisoryLock(tx, `agent-model-binding:${world.alpha}:${agent}`, 'shared');
      return await tx.query<{ provider: string }>(
        'select provider from public.agent_model_bindings where business_id = $1 and agent_actor_id = $2',
        [world.alpha, agent],
      );
    });
    const revocation = transaction(revoke);
    try {
      await waiting(2);
      release.release();
      const [result, read] = await Promise.all([binding, reader, revocation]);
      expect(result.status, result.printed).toBe(0);
      expect(read).toEqual([{ provider: 'claude' }]);
    } finally {
      release.release();
      await Promise.allSettled([binding, reader, revocation]);
      await restoreGrant();
    }
  });

  it('a session ending holding the audit chain commits before the binding and refuses it', async () => {
    const agent = await agentOf(world);
    const sessionId = randomUUID();
    const token = await signBearer({ ...originalClaims(), session_id: sessionId });
    const held = latch();
    const release = latch();
    const ending = transaction(async (tx) => {
      await advisoryLock(tx, world.alpha);
      held.release();
      await release.promise;
      await endOwnSession(tx, world.operatorPerson, sessionId);
    });
    await held.promise;
    const binding = runBinding(world, bindArgs(agent), { env: { OPS_ASTRO_TOKEN: token } });
    try {
      await waiting();
      release.release();
      const [result] = await Promise.all([binding, ending]);
      expect(result.status).toBe(1);
      expect(result.printed).toContain('no longer the operator');
      expect(await bindingOf(world, agent)).toEqual([]);
      expect(await bindingAudit(world, agent)).toEqual([]);
    } finally {
      release.release();
      await Promise.allSettled([binding, ending]);
    }
  });

  it('a later session ending waits until the admitted binding commits', async () => {
    const agent = await agentOf(world);
    const sessionId = randomUUID();
    const token = await signBearer({ ...originalClaims(), session_id: sessionId });
    const held = latch();
    const release = latch();
    const binding = runBinding(world, bindArgs(agent), {
      env: { OPS_ASTRO_TOKEN: token },
      at: async (point) => {
        if (point === 'chain-held') {
          held.release();
          await release.promise;
        }
      },
    });
    await held.promise;
    const ending = transaction(async (tx) => {
      await endOwnSession(tx, world.operatorPerson, sessionId);
    });
    try {
      await waiting();
      release.release();
      const [result] = await Promise.all([binding, ending]);
      expect(result.status, result.printed).toBe(0);
      expect(await bindingAudit(world, agent)).toHaveLength(1);
      expect(
        (await runBinding(world, bindArgs(agent, 'chatgpt'), { env: { OPS_ASTRO_TOKEN: token } }))
          .status,
      ).toBe(1);
    } finally {
      release.release();
      await Promise.allSettled([binding, ending]);
    }
  });

  it('a bearer that expires during an administrative wait cannot commit the binding', async () => {
    const agent = await agentOf(world);
    const exp = Math.floor(Date.now() / 1000) + 2;
    const token = await signBearer({ ...originalClaims(), exp });
    const result = await runBinding(world, bindArgs(agent), {
      env: { OPS_ASTRO_TOKEN: token },
      at: async (point) => {
        if (point === 'target-held') await delay(Math.max(0, (exp + 1) * 1000 - Date.now()));
      },
    });
    expect(result.status).toBe(1);
    expect(result.printed).toContain('no longer the operator');
    expect(await bindingOf(world, agent)).toEqual([]);
    expect(await bindingAudit(world, agent)).toEqual([]);
  });

  it('an operator grant that expires during the hold is judged on the current database clock', async () => {
    const agent = await agentOf(world);
    const expires = new Date(Date.now() + 2000);
    await world.db.admin.execute(
      "update public.grants set expires_at = $3 where business_id = $1 and subject_id = $2 and collection = 'operations'",
      [world.alpha, world.operatorPerson, expires],
    );
    try {
      const result = await runBinding(world, bindArgs(agent), {
        at: async (point) => {
          if (point === 'target-held')
            await delay(Math.max(0, expires.getTime() + 50 - Date.now()));
        },
      });
      expect(result.status).toBe(1);
      expect(result.printed).toContain('no longer the operator');
      expect(await bindingOf(world, agent)).toEqual([]);
      expect(await bindingAudit(world, agent)).toEqual([]);
    } finally {
      await restoreGrant();
    }
  });
});
