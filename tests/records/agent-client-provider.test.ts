// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant isolation: Real agent API reads require client AI permission and a provider bound to the acting identity.

import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { serverUrl } from '../acceptance/world.ts';
import { harness, outcome, useClientsWorld } from '../authority/c32-clients-world.ts';
import { freshClient, standingCredential } from './client-record-world.ts';
import { asAgent } from './brand-voice-world.ts';
import {
  FORMS,
  admittedClient,
  assessProvider,
  bindProvider,
  deniedClient,
  noClientContent,
  permitClient,
  providerClient,
  readProviderClient,
} from './agent-client-provider-world.ts';

useClientsWorld();

describe.skipIf(serverUrl === undefined)('client content needs the acting agent provider', () => {
  it.each(FORMS)('the bound, assessed and permitted provider reads %s', async (form) => {
    const client = await providerClient('Provider Allowed');
    admittedClient(await readProviderClient(client, form), form);
    await bindProvider('chatgpt');
    admittedClient(await readProviderClient(client, form), form);
  });

  it.each(FORMS)('AI off, unlisted, unassessed and health refuse %s uniformly', async (form) => {
    const client = await providerClient('Provider Denied');
    await permitClient(client.clientId, { enabled: false });
    deniedClient(await readProviderClient(client, form), client.clientId);
    await permitClient(client.clientId, { providers: ['chatgpt'] });
    deniedClient(await readProviderClient(client, form), client.clientId);
    await permitClient(client.clientId);
    await assessProvider('claude', false);
    deniedClient(await readProviderClient(client, form), client.clientId);
    await assessProvider('claude');
    await permitClient(client.clientId, { health: true });
    deniedClient(await readProviderClient(client, form), client.clientId);
  });

  it.each(FORMS)('missing or revoked binding admits no %s, including a replay', async (form) => {
    const client = await providerClient('Provider Missing');
    const { db, alpha, agent } = harness.world;
    await db.admin.execute(
      'delete from public.agent_model_bindings where business_id = $1 and agent_actor_id = $2',
      [alpha, agent.actorId],
    );
    deniedClient(await readProviderClient(client, form), client.clientId);
    await bindProvider('claude');
    const operationId = randomUUID();
    admittedClient(await readProviderClient(client, form, { operationId }), form);
    await bindProvider(null);
    deniedClient(await readProviderClient(client, form, { operationId }), client.clientId);
  });
});

describe.skipIf(serverUrl === undefined)('request fields cannot choose the agent provider', () => {
  it.each(FORMS)(
    'forged provider fields neither supply nor override the binding for %s',
    async (form) => {
      const client = await providerClient('Provider Forged');
      const forged = { provider: 'chatgpt', model: 'chatgpt', egressName: 'chatgpt' };
      await bindProvider(null);
      deniedClient(await readProviderClient(client, form, forged), client.clientId);
      await bindProvider('claude');
      await permitClient(client.clientId, { providers: ['chatgpt'] });
      deniedClient(await readProviderClient(client, form, forged), client.clientId);
      await permitClient(client.clientId, { providers: ['claude'] });
      admittedClient(await readProviderClient(client, form, forged), form);
    },
  );
});

describe.skipIf(serverUrl === undefined)(
  'provider admission retains the delegation boundary',
  () => {
    it.each(FORMS)('another client and business disclose no %s', async (form) => {
      const client = await providerClient('Provider Own');
      const other = await freshClient('Provider Other');
      const foreign = await freshClient('Provider Foreign', harness.world.bea.token, 'bravo');
      for (const clientId of [other.id, foreign.id]) {
        // oxlint-disable-next-line no-await-in-loop -- each delegation target is checked independently
        const read = await readProviderClient(client, form, { clientId });
        expect(outcome(read)).toEqual({ status: 403, code: 'DELEGATION_OUT_OF_PURPOSE' });
        noClientContent(read, clientId);
      }
    });

    it.each(FORMS)('a standing credential still reads no %s', async (form) => {
      const client = await providerClient('Provider Standing');
      const credential = await standingCredential();
      const read = await asAgent(
        '/questionnaire/get',
        { clientId: client.clientId, form },
        undefined,
        credential,
      );
      expect(outcome(read)).toEqual({ status: 403, code: 'DELEGATION_EXCLUDES_OPERATION' });
      noClientContent(read, client.clientId);
    });

    it('deactivating the delegated identity prevents content despite its retained binding', async () => {
      const client = await providerClient('Provider Inactive');
      const { db, alpha, agent } = harness.world;
      await db.admin.execute(
        'update public.actors set active = false, deactivated_at = clock_timestamp() where business_id = $1 and id = $2',
        [alpha, agent.actorId],
      );
      try {
        const read = await readProviderClient(client, 'brand_voice');
        expect(outcome(read)).toEqual({ status: 401, code: 'AUTH_NO_AGENT_IDENTITY' });
        noClientContent(read, client.clientId);
      } finally {
        await db.admin.execute(
          'update public.actors set active = true, deactivated_at = null where business_id = $1 and id = $2',
          [alpha, agent.actorId],
        );
      }
    });
  },
);
