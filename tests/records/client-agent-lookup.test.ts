// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant isolation: A standing credential without a trusted provider receives one content-free refusal for client facts, lists and Docs, whatever the client's mark or the supplied identifier.

import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { serverUrl } from '../acceptance/world.ts';
import { harness, useClientsWorld } from '../authority/c32-clients-world.ts';
import { freshClient, GOOD_ABN, update } from './client-record-world.ts';
import { agentClient, lookupCredential, markPermission } from './client-agent-lookup-world.ts';

useClientsWorld();

const WITHHELD = {
  refused: true,
  code: 'CLIENT_MODEL_USE_OFF',
  names: [],
  fixes: ['This agent credential has no trusted model provider for client content.'],
};

describe.skipIf(serverUrl === undefined)('client lookup without a trusted provider', () => {
  it('keeps the credential capabilities read available', async () => {
    const agent = agentClient(await lookupCredential());
    expect(await agent.read('session.capabilities', {})).toMatchObject({ ok: true });
  });

  it('refuses the same credential before permission, while marked and after withdrawal without returning facts', async () => {
    const client = await freshClient('Example Lookup Client');
    await update(client.id, client.revision, { abn: GOOD_ABN });
    const agent = agentClient(await lookupCredential());
    expect(await agent.read('record.get', { recordId: client.id })).toEqual(WITHHELD);
    await markPermission(client.id, true);
    expect(await agent.read('record.get', { recordId: client.id })).toEqual(WITHHELD);
    await markPermission(client.id, false);
    expect(await agent.read('record.get', { recordId: client.id })).toEqual(WITHHELD);
  });

  it('returns no client index, folder names, page ids or page content through the operations client', async () => {
    const agent = agentClient(await lookupCredential());
    expect(await agent.read('client.list', {})).toEqual(WITHHELD);
    expect(await agent.read('docs.tree', {})).toEqual(WITHHELD);
    expect(await agent.read('docs.page', { pageId: randomUUID() })).toEqual(WITHHELD);
  });

  it('does not distinguish a foreign client or missing client and never trusts a provider in the request', async () => {
    const foreign = await freshClient('Example Foreign Lookup', harness.world.bea.token, 'bravo');
    const agent = agentClient(await lookupCredential());
    expect(await agent.read('record.get', { recordId: foreign.id })).toEqual(WITHHELD);
    expect(await agent.read('record.get', { recordId: randomUUID() })).toEqual(WITHHELD);
    expect(await agent.read('record.get', { recordId: foreign.id, provider: 'replay' })).toEqual(
      WITHHELD,
    );
  });
});
