// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: The voice answer copy behind the first-client gate: questionnaire.import is classed client-data, and with the gate shut on a real-data installation a dry run and an apply are each refused GATE_SHUT and nothing is written.
/* eslint-disable max-lines-per-function -- one suite on one world, its cases in order */
//
// First-client gate coverage for copying the voice app's answers: `questionnaire.import` brings
// client data in, so the catalogue classes it `client-data`; on an installation holding real
// data with a gate item open, the owner's import is refused GATE_SHUT in plain words, naming
// the open item, for a dry run and an apply alike, and nothing is written. Its own world,
// because the installation's mode is the database's. Every name is made up.

import { describe, expect, it } from 'vitest';
import { COMMAND_EFFECTS, classOf } from '../../packages/core-wire/src/index.ts';
import { GATE_ITEMS } from '../../packages/core-commands/src/index.ts';
import { gateRecordBody } from '../acceptance/role-case-gate-bodies.ts';
import { serverUrl } from '../acceptance/world.ts';
import { harness, outcome, useClientsWorld } from '../authority/c32-clients-world.ts';
import { freshClient } from './client-record-world.ts';
import { answersOf } from './brand-voice-world.ts';
import { importSpace, importStored, space } from './brand-voice-import-world.ts';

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

describe.skipIf(serverUrl === undefined)(
  'the voice answer copy behind the first-client gate',
  () => {
    it('questionnaire.import is classed client-data', () => {
      const effects: Readonly<Record<string, (typeof COMMAND_EFFECTS)['record.update']>> =
        COMMAND_EFFECTS;
      const declared = effects['questionnaire.import'];
      expect(declared).toBeDefined();
      if (declared !== undefined) expect(classOf(declared)).toBe('client-data');
    });

    it('with the gate shut, the owner’s dry run and apply are each refused GATE_SHUT in plain words, and nothing is written', async () => {
      const client = await freshClient('Gated Import');
      await shutGateOnPhoneAlerts();
      const before = await importStored();
      for (const apply of [false, true]) {
        // oxlint-disable-next-line no-await-in-loop -- a dry run, then an apply
        const refused = await importSpace(space(client.id, 'Gated'), { apply });
        expect(outcome(refused).code, String(apply)).toBe('GATE_SHUT');
        expect(refused.body['names']).toEqual(['phone-alerts']);
        expect(refused.text).toMatch(/[A-Z][a-z]+ [a-z]+/u);
      }
      expect(await importStored()).toEqual(before);
      expect((await answersOf(client.id))['answers']).toEqual({});
    });
  },
);
