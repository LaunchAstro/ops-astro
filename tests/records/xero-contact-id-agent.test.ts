// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: Xero contact id and agents (#2643, register 38): no delegation naming billing:manage is minted for an agent (DELEGATION_WIDENS, #2649); an agent is refused inside a record:write delegation for the client and on a client with no agent edits on; each refusal writes nothing.
/* eslint-disable max-lines-per-function -- one suite on one world, its cases in order */
//
// #2643 and round register 38: agents change a client's facts only inside
// their delegation, the client's "no agent edits" switch always refuses, and
// the first-client gate sits in front (`xero-contact-id-gate.test.ts`). The
// Xero ContactID is the money mapping under `billing:manage`, a money key no
// agent may hold (CAPABILITY-SLICES key table: agent no; `agentMayHold`), so
// an agent never sets it. No delegation carries `billing:manage`: the mint
// refuses it, naming the pair, and writes nothing. The command is declared
// never an agent's too, so an agent inside a full `record:write` delegation
// for the client is refused, and so is one on a client with "no agent edits"
// on. Each refusal writes nothing.
// Every name and id is made up.

import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { mintDelegation } from '../../packages/core-records/src/authority/delegations.ts';
import { serverUrl } from '../acceptance/world.ts';
import { as, harness, outcome, useClientsWorld } from '../authority/c32-clients-world.ts';
import { delegationFor, freshClient } from './client-record-world.ts';
import { agentSetXero, contactId, storedIds, xeroOf } from './xero-contact-id-world.ts';

useClientsWorld();

describe.skipIf(serverUrl === undefined)('a Xero contact id and an agent', () => {
  it('no delegation naming billing:manage for the client is minted for an agent, and nothing is written', async () => {
    const client = await freshClient('Money Key Clinic');
    const { world } = harness;
    const before = await storedIds();
    const minted = await world.db.app.withBusiness(
      world.alpha,
      async (tx) =>
        await mintDelegation(tx, {
          agentActorId: world.agent.actorId,
          delegatePersonId: String(world.ada.personId),
          mintedByActorId: String(world.ada.actorId),
          purpose: 'xero_money_key',
          collections: ['billing'],
          actions: ['manage'],
          purposeScope: { kind: 'record', id: client.id },
          expiresAt: new Date(Date.now() + 3_600_000),
        }),
    );
    expect(minted.ok || minted.refusal.code).toBe('DELEGATION_WIDENS');
    expect(minted.ok || minted.refusal.fixes.join(' ')).toContain('no agent holds billing:manage');
    expect(await storedIds()).toEqual(before);
    expect(await xeroOf(client.id)).toEqual([]);
  });

  it('an agent inside its record:write delegation for the client is refused and nothing is written', async () => {
    const client = await freshClient('Delegated Xero Clinic');
    const credential = await delegationFor(client.id, 'xero_inside_delegation');
    const before = await storedIds();
    const answer = await agentSetXero(credential, client.id, contactId());
    expect(outcome(answer).status).toBe(403);
    expect(await storedIds()).toEqual(before);
    expect(await xeroOf(client.id)).toEqual([]);
  });

  it('an agent on a client with "no agent edits" on is refused and nothing is written', async () => {
    const client = await freshClient('No Agent Clinic');
    const credential = await delegationFor(client.id, 'xero_no_agent_edits');
    const switched = await as('/client/set_privacy', {
      operationId: randomUUID(),
      clientId: client.id,
      modelEgress: false,
      providers: [],
      handlesHealth: false,
      noAgentEdits: true,
    });
    expect(outcome(switched)).toEqual({ status: 200, code: 'ok' });
    const before = await storedIds();
    const answer = await agentSetXero(credential, client.id, contactId());
    expect(outcome(answer).status).toBe(403);
    expect(await storedIds()).toEqual(before);
  });
});
