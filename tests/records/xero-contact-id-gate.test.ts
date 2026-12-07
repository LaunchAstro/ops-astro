// SPDX-License-Identifier: AGPL-3.0-only
//
// #2643: the first-client gate stands in front of a client's Xero ContactID.
// `record.set_external_id` writes a client's row, so the catalogue classes it
// `client-data`; on an installation holding real data with a gate item open,
// a person holding `billing:manage` is refused GATE_SHUT naming the open
// item, an agent is refused too, and nothing is written. Its own world,
// because the installation's mode is the database's. Every name is made up.

import { describe, expect, it } from 'vitest';
import { COMMAND_EFFECTS, classOf } from '../../packages/core-wire/src/index.ts';
import { GATE_ITEMS } from '../../packages/core-commands/src/index.ts';
import { gateRecordBody } from '../acceptance/role-case-gate-bodies.ts';
import { serverUrl } from '../acceptance/world.ts';
import { harness, outcome, useClientsWorld } from '../authority/c32-clients-world.ts';
import { delegationFor, freshClient } from './client-record-world.ts';
import { agentSetXero, contactId, setXero, storedIds } from './xero-contact-id-world.ts';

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

describe.skipIf(serverUrl === undefined)('a Xero contact id behind the first-client gate', () => {
  it('with the gate shut, a billing:manage holder is refused GATE_SHUT, an agent is refused, and nothing is written', async () => {
    expect(classOf(COMMAND_EFFECTS['record.set_external_id'])).toBe('client-data');
    const client = await freshClient('Gated Xero Clinic');
    const credential = await delegationFor(client.id, 'xero_gated');
    await shutGateOnPhoneAlerts();
    const before = await storedIds();
    const byPerson = await setXero(client.id, contactId());
    expect(outcome(byPerson).code).toBe('GATE_SHUT');
    expect(byPerson.body['names']).toEqual(['phone-alerts']);
    const cleared = await setXero(client.id, null);
    expect(outcome(cleared).code).toBe('GATE_SHUT');
    const byAgent = await agentSetXero(credential, client.id, contactId());
    expect(outcome(byAgent).status).toBe(403);
    expect(await storedIds()).toEqual(before);
  });
});
