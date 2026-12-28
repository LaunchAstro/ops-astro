// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: The voice sections copy behind the first-client gate: with the gate shut on a real-data installation, a sections dry run and apply are each refused GATE_SHUT and nothing is written.
//
// First-client gate coverage for copying the voice app's roadmap answers and consent receipts:
// a sections call is `questionnaire.import`, classed `client-data`, so on an installation
// holding real data with a gate item open the owner's call is refused GATE_SHUT in plain words,
// naming the open item, for a dry run and an apply alike, and nothing is written. Its own
// world, because the installation's mode is the database's. Every name is made up.

import { describe, expect, it } from 'vitest';
import { GATE_ITEMS } from '../../packages/core-commands/src/index.ts';
import { gateRecordBody } from '../acceptance/role-case-gate-bodies.ts';
import { serverUrl } from '../acceptance/world.ts';
import { harness, outcome, useClientsWorld } from '../authority/c32-clients-world.ts';
import { freshClient } from './client-record-world.ts';
import { answersOf } from './brand-voice-world.ts';
import {
  importSections,
  receipt,
  roadmapOf,
  sectionsStored,
} from './voice-import-sections-world.ts';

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
  'the voice sections copy behind the first-client gate',
  () => {
    it('with the gate shut, the owner’s sections dry run and apply are each refused GATE_SHUT in plain words, and nothing is written', async () => {
      const client = await freshClient('Gated Sections');
      await shutGateOnPhoneAlerts();
      const before = await sectionsStored();
      for (const apply of [false, true]) {
        // oxlint-disable-next-line no-await-in-loop -- a dry run, then an apply
        const refused = await importSections(
          client.id,
          { roadmap: roadmapOf('Gated', 3), consents: [receipt(1)] },
          { apply },
        );
        expect(outcome(refused).code, String(apply)).toBe('GATE_SHUT');
        expect(refused.body['names']).toEqual(['phone-alerts']);
        expect(refused.text).toMatch(/[A-Z][a-z]+ [a-z]+/u);
      }
      expect(await sectionsStored()).toEqual(before);
      const read = await answersOf(client.id);
      expect(read['answers']).toEqual({});
      expect(read['consentHistory']).toEqual([]);
    });
  },
);
