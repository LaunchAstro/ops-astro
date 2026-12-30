// SPDX-License-Identifier: AGPL-3.0-only
//
// First-client gate coverage for a voice pack (#2739): `voice_pack.publish` writes client data,
// so the catalogue classes it `client-data`; on an installation holding real data with a gate
// item open, the owner's publish is refused GATE_SHUT, naming the open item, and nothing is
// written. Its own world, because the installation's mode is the database's. All made up.

import { describe, expect, it } from 'vitest';
import { COMMAND_EFFECTS, classOf } from '../../packages/core-wire/src/index.ts';
import { GATE_ITEMS } from '../../packages/core-commands/src/index.ts';
import { gateRecordBody } from '../acceptance/role-case-gate-bodies.ts';
import { serverUrl } from '../acceptance/world.ts';
import { harness, outcome, useClientsWorld } from '../authority/c32-clients-world.ts';
import {
  handoffFingerprint,
  packBody,
  packCount,
  publish,
  submittedClient,
} from './questionnaire-pack-world.ts';
import { feedback, grade, packedClient, reviewsStored } from './questionnaire-review-world.ts';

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

describe.skipIf(serverUrl === undefined)('voice packs behind the first-client gate', () => {
  it.each([
    'voice_pack.publish',
    'voice_pack.mark_ready',
    'voice_pack.publish_page',
    'voice_pack.portrait',
    'voice_review.verdict',
    'voice_review.feedback',
    'voice_review.request_refinement',
    'voice_review.finish',
  ] as const)('%s is classed client-data', (name) => {
    expect(classOf(COMMAND_EFFECTS[name])).toBe('client-data');
  });

  it('with the gate shut, the owner’s publish and the client’s review are refused GATE_SHUT and nothing is written', async () => {
    const client = await submittedClient('Gated Pack');
    const body = packBody(client.clientId, await handoffFingerprint(client.clientId));
    const reviewed = await packedClient('Gated Review');
    const reviews = await reviewsStored();
    await shutGateOnPhoneAlerts();
    for (const save of [grade, feedback])
      // oxlint-disable-next-line no-await-in-loop -- one save after another
      expect(outcome(await save(reviewed)).code).toBe('GATE_SHUT');
    expect(await reviewsStored()).toBe(reviews);
    const refused = await publish(body);
    expect(outcome(refused).code).toBe('GATE_SHUT');
    expect(refused.body['names']).toEqual(['phone-alerts']);
    expect(await packCount(client.clientId)).toBe(0);
  });
});
