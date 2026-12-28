// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: A client's contacts behind the first-client gate: the five contact commands are client data, so with a gate item open on real data a person and an agent inside its delegation are refused GATE_SHUT and nothing is written.
//
// The first-client gate stands in front of a client's contacts: each of the
// five contact commands writes client data, so the catalogue classes it
// `client-data`; on an installation holding real data with a gate item open,
// a person and an agent inside its delegation are each refused GATE_SHUT,
// naming the open item, and nothing is written. Its own world, because the
// installation's mode is the database's. Every name is made up.

import { describe, expect, it } from 'vitest';
import { COMMAND_EFFECTS, classOf } from '../../packages/core-wire/src/index.ts';
import { GATE_ITEMS } from '../../packages/core-commands/src/index.ts';
import { gateRecordBody } from '../acceptance/role-case-gate-bodies.ts';
import { serverUrl } from '../acceptance/world.ts';
import { harness, outcome, useClientsWorld } from '../authority/c32-clients-world.ts';
import { delegationFor, freshClient } from './client-record-world.ts';
import {
  CONTACT,
  PERSON_COMMANDS,
  addTo,
  send,
  sendAsAgent,
  stored,
} from './client-contacts-commands-world.ts';
import { LINK_COMMANDS, linkService, makeService } from './client-services-world.ts';

useClientsWorld();

const CONTACT_COMMANDS = [
  'record.create',
  'record.update',
  'record.link',
  'record.unlink',
  'record.set_main_contact',
] as const;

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

describe.skipIf(serverUrl === undefined)("a client's contacts behind the first-client gate", () => {
  it('every contact command is classed client-data', () => {
    // Read by name, so a command the catalogue lacks fails here rather than in the compiler.
    const effects: Readonly<Record<string, (typeof COMMAND_EFFECTS)['record.update']>> =
      COMMAND_EFFECTS;
    for (const name of CONTACT_COMMANDS) {
      const declared = effects[name];
      expect(declared, name).toBeDefined();
      if (declared !== undefined) expect(classOf(declared), name).toBe('client-data');
    }
  });

  it('with the gate shut, a person and an agent inside its delegation are refused GATE_SHUT and nothing is written', async () => {
    const client = await freshClient('Gated Contacts');
    const personId = await addTo(client.id, { name: 'Gil Gated' });
    const credential = await delegationFor(client.id, 'contacts_gated');
    // #2646: a client's services, and the service list, behind the same gate.
    const serviceId = await makeService('Gated Service');
    await linkService(client.id, serviceId);
    await shutGateOnPhoneAlerts();
    const before = await stored();
    for (const [name, command] of [
      ['record.create', CONTACT.add(client.id, { name: 'Never Added' })] as const,
      ...PERSON_COMMANDS(client.id, personId),
      ...LINK_COMMANDS(client.id, serviceId),
    ]) {
      // oxlint-disable-next-line no-await-in-loop -- each refusal measured alone
      const byPerson = await send(command);
      // oxlint-disable-next-line no-await-in-loop -- each refusal measured alone
      const byAgent = await sendAsAgent(credential, command);
      for (const [answer, who] of [
        [byPerson, 'person'],
        [byAgent, 'agent'],
      ] as const) {
        expect(outcome(answer).code, `${name} ${who}`).toBe('GATE_SHUT');
        expect(answer.body['names'], `${name} ${who}`).toEqual(['phone-alerts']);
      }
    }
    expect(await stored()).toEqual(before);
  });
});
