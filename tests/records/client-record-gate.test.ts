// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: Client facts behind the first-client gate (#2642): record.update is client data, so with a gate item open on real data a person and an agent inside its delegation are refused GATE_SHUT and nothing is written.
//
// #2642, round register 38: the first-client gate stands in front of a
// client's facts. `record.update` writes client data, so the catalogue
// classes it `client-data`; on an installation holding real data with a gate
// item open, a person and an agent inside its delegation are each refused
// GATE_SHUT, naming the open item, and nothing is written. Its own world,
// because the installation's mode is the database's. Every name is made up.

import { describe, expect, it } from 'vitest';
import { COMMAND_EFFECTS, classOf } from '../../packages/core-wire/src/index.ts';
import { GATE_ITEMS } from '../../packages/core-commands/src/index.ts';
import { gateRecordBody } from '../acceptance/role-case-gate-bodies.ts';
import { serverUrl } from '../acceptance/world.ts';
import { harness, outcome, useClientsWorld } from '../authority/c32-clients-world.ts';
import { agentUpdate, delegationFor, freshClient, stored, update } from './client-record-world.ts';

useClientsWorld();

/** Real data with every item done, then phone alerts reopened: the gate is shut. */
async function shutGateOnPhoneAlerts(): Promise<void> {
  const { admin } = harness.world.db;
  const items = GATE_ITEMS.map((item) => gateRecordBody(item));
  await admin.execute('update ops.installation set operator_business_id = $1', [
    harness.world.alpha,
  ]);
  await admin.execute(
    `insert into ops.gate_items (item, evidence, statement)
     select * from unnest($1::text[], $2::text[], $3::text[]) on conflict (item) do nothing`,
    [
      items.map((one) => one['item']),
      items.map((one) => one['evidence']),
      items.map((one) => one['statement'] ?? null),
    ],
  );
  await admin.execute("update ops.installation set mode = 'real'");
  await admin.execute("delete from ops.gate_items where item = 'phone-alerts'");
}

describe.skipIf(serverUrl === undefined)('a client record behind the first-client gate', () => {
  it('with the gate shut, a person and an agent inside its delegation are refused GATE_SHUT and nothing is written', async () => {
    expect(classOf(COMMAND_EFFECTS['record.update'])).toBe('client-data');
    const client = await freshClient('Gated Clinic');
    const credential = await delegationFor(client.id, 'client_facts_gated');
    await shutGateOnPhoneAlerts();
    const before = await stored();
    const byPerson = await update(client.id, client.revision, { tier: 'Gold' });
    const byAgent = await agentUpdate(credential, client.id, client.revision, { tier: 'Gold' });
    for (const [answer, who] of [
      [byPerson, 'person'],
      [byAgent, 'agent'],
    ] as const) {
      expect(outcome(answer).code, who).toBe('GATE_SHUT');
      expect(answer.body['names'], who).toEqual(['phone-alerts']);
    }
    expect(await stored()).toEqual(before);
  });
});
