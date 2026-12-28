// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: The operator alone binds, changes and revokes an active same-business agent provider; binding and operator audit commit together or roll back together, and refusals print no secrets.

import { setTimeout as delay } from 'node:timers/promises';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { payloadDigest } from '../../packages/core-digest/src/index.ts';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import { agentOf, makeWorld, type World } from './agent-login.fixture.ts';
import { bindingAudit, bindingOf, bindArgs, runBinding } from './agent-model-binding.fixture.ts';

await import(new URL('../support/pooler-at-loopback.mjs', import.meta.url).href);
Reflect.set(globalThis, Symbol.for('ops-astro.test.plaintext-at-loopback'), true);
const serverUrl = databaseUrlFromEnvironment();
let world: World;

// eslint-disable-next-line max-lines-per-function -- ordered operator lifecycle cases share one migrated world
describe.skipIf(serverUrl === undefined)('operator agent model binding', () => {
  beforeAll(async () => {
    world = await makeWorld(serverUrl ?? '');
  }, 60_000);
  afterAll(async () => await world?.close());

  it('binds, changes and revokes with the operator provenance and one audit per act', async () => {
    const agent = await agentOf(world);
    for (const provider of ['claude', 'chatgpt']) {
      // oxlint-disable-next-line no-await-in-loop -- the next act changes this same binding
      const result = await runBinding(world, bindArgs(agent, provider));
      expect(result.status, result.printed).toBe(0);
      expect(result.printed).toContain(provider);
      expect(result.printed).toContain('declaration');
      // oxlint-disable-next-line no-await-in-loop -- read the committed state after this act
      expect(await bindingOf(world, agent)).toEqual([
        { provider, operator_person_id: world.operatorPerson },
      ]);
      for (const secret of world.secrets) expect(result.printed).not.toContain(secret);
    }
    const revoked = await runBinding(world, ['revoke', '--agent', agent]);
    expect(revoked.status, revoked.printed).toBe(0);
    expect(await bindingOf(world, agent)).toEqual([
      { provider: null, operator_person_id: world.operatorPerson },
    ]);
    const audit = await bindingAudit(world, agent);
    expect(audit.map((row) => row.declared)).toEqual(
      ['claude', 'chatgpt', null].map((provider) =>
        payloadDigest({ agentActorId: agent, provider }),
      ),
    );
    expect(audit.map((row) => row.attempted)).toEqual([null, null, null]);
    expect(audit.map((row) => row.person_id)).toEqual(
      Array.from({ length: 3 }, () => world.operatorPerson),
    );
    expect(world.provider.calls).toEqual([]);
  });

  it('refuses a person, an inactive agent and a foreign agent without a binding or audit', async () => {
    const inactive = await agentOf(world, { active: false });
    const [foreignOwner] = await world.db.admin.execute<{ id: string }>(
      "insert into public.people (business_id, id, display_name) values ($1, gen_random_uuid(), 'Foreign owner') returning id",
      [world.beta],
    );
    const foreign = await agentOf(world, { business: world.beta, owner: foreignOwner?.id ?? '' });
    for (const agent of [world.ownerActor, inactive, foreign]) {
      // oxlint-disable-next-line no-await-in-loop -- each refusal checked alone
      const result = await runBinding(world, bindArgs(agent));
      expect(result.status).toBe(1);
      // oxlint-disable-next-line no-await-in-loop -- inspect only the refused target
      expect(await bindingOf(world, agent)).toEqual([]);
      // oxlint-disable-next-line no-await-in-loop -- no applied event on refusal
      expect(await bindingAudit(world, agent)).toEqual([]);
    }
  });

  it('rolls back the binding and audit together when the administrative act fails', async () => {
    const agent = await agentOf(world);
    expect((await runBinding(world, bindArgs(agent))).status).toBe(0);
    let reachedWritten = false;
    const result = await runBinding(world, bindArgs(agent, 'chatgpt'), {
      at: (point) => {
        if (point === 'written') {
          reachedWritten = true;
          throw new Error(world.secrets[0]);
        }
        return Promise.resolve();
      },
    });
    expect(reachedWritten).toBe(true);
    expect(result.status).toBe(1);
    for (const secret of world.secrets) expect(result.printed).not.toContain(secret);
    expect(await bindingOf(world, agent)).toEqual([
      { provider: 'claude', operator_person_id: world.operatorPerson },
    ]);
    expect(await bindingAudit(world, agent)).toHaveLength(1);
  });

  it('rolls back both records when the administrative act passes its five-second deadline', async () => {
    const agent = await agentOf(world);
    let reachedWritten = false;
    const result = await runBinding(world, bindArgs(agent), {
      at: async (point) => {
        if (point === 'written') {
          reachedWritten = true;
          await delay(5100);
        }
      },
    });
    expect(reachedWritten).toBe(true);
    expect(result.status).toBe(1);
    expect(await bindingOf(world, agent)).toEqual([]);
    expect(await bindingAudit(world, agent)).toEqual([]);
  }, 10_000);

  it('refuses a missing bearer, an agent marker and a revoked operator grant', async () => {
    const agent = await agentOf(world);
    expect(
      (await runBinding(world, bindArgs(agent), { env: { OPS_ASTRO_TOKEN: '' } })).status,
    ).toBe(1);
    expect(
      (await runBinding(world, bindArgs(agent), { env: { OPS_ASTRO_AGENT: 'true' } })).status,
    ).toBe(1);
    await world.db.admin.execute(
      "update public.grants set revoked_at = clock_timestamp() where business_id = $1 and subject_id = $2 and collection = 'operations'",
      [world.alpha, world.operatorPerson],
    );
    expect((await runBinding(world, bindArgs(agent))).status).toBe(1);
    expect(await bindingOf(world, agent)).toEqual([]);
    expect(await bindingAudit(world, agent)).toEqual([]);
  });
});
