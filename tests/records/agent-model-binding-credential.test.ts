// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant isolation: Standing credentials cannot assert or inherit a provider and revocation closes their stored agent binding.

import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { holdAgentModelProvider } from '../../packages/core-records/src/authority/agent-model-binding.ts';
import { lockAccess } from '../../packages/core-records/src/authority/access.ts';
import { serverUrl } from '../acceptance/world.ts';
import { as, harness, outcome, useClientsWorld } from '../authority/c32-clients-world.ts';
import { bindProvider } from './agent-client-provider-world.ts';

useClientsWorld();

async function providerOf(actorId: string) {
  return await harness.world.db.app.withBusiness(harness.world.alpha, async (tx) => {
    await lockAccess(tx, 'shared');
    return await holdAgentModelProvider(tx, actorId);
  });
}

describe.skipIf(serverUrl === undefined)(
  'a standing credential has its own provider identity',
  () => {
    it('issue rejects forged provider fields, inherits no other identity binding and revocation closes the bound actor', async () => {
      await bindProvider('claude');
      const body = {
        scope: [{ collection: 'record', action: 'write' }],
        expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
        purpose: 'Synthetic credential provider test',
      };
      const forged = await as('/credential/issue', {
        ...body,
        operationId: randomUUID(),
        provider: 'chatgpt',
        model: 'chatgpt',
        egressName: 'chatgpt',
      });
      expect(forged.code).toBe('COMMAND_BODY_INVALID');
      const issued = await as('/credential/issue', { ...body, operationId: randomUUID() });
      expect(outcome(issued)).toEqual({ status: 200, code: 'ok' });
      const detail = issued.body['detail'] as Record<string, unknown>;
      const actorId = String(detail['agentActorId']);
      expect(await providerOf(actorId)).toBeUndefined();
      const { world } = harness;
      await world.db.admin.execute(
        `insert into public.agent_model_bindings
         (business_id, agent_actor_id, provider, operator_person_id) values ($1, $2, 'chatgpt', $3)`,
        [world.alpha, actorId, world.ada.personId],
      );
      expect(await providerOf(actorId)).toBe('chatgpt');
      const revoked = await as('/credential/revoke', {
        operationId: randomUUID(),
        credentialId: detail['credentialId'],
      });
      expect(outcome(revoked)).toEqual({ status: 200, code: 'ok' });
      expect(await providerOf(actorId)).toBeUndefined();
      expect(
        await world.db.admin.execute(
          'select provider from public.agent_model_bindings where business_id = $1 and agent_actor_id = $2',
          [world.alpha, actorId],
        ),
      ).toEqual([{ provider: 'chatgpt' }]);
    });
  },
);
