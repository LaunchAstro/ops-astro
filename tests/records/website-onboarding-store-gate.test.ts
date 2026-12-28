// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: First-client gate in front of the website form: with the gate shut on a real-data installation a website answer and submit are GATE_SHUT naming the open item, writing nothing.
/* eslint-disable max-lines-per-function -- one suite on one world, its cases in order */
//
// The first-client gate in front of the website form: a website answer and a website submit are
// the same client-data commands a brand voice answer and submit are, so on an installation
// holding real data with a gate item open each is refused GATE_SHUT in plain words, naming the
// open item, and nothing is written; the website answers still read. Its own world, because the
// installation's mode is the database's. Every name is made up.

import { describe, expect, it } from 'vitest';
import { GATE_ITEMS } from '../../packages/core-commands/src/index.ts';
import { gateRecordBody } from '../acceptance/role-case-gate-bodies.ts';
import { serverUrl } from '../acceptance/world.ts';
import { harness, outcome, useClientsWorld } from '../authority/c32-clients-world.ts';
import { freshClient } from './client-record-world.ts';
import { clientPerson, said } from './brand-voice-world.ts';
import {
  PHONE,
  formsStored,
  meetRequired,
  webAnswer,
  webSubmit,
  websiteCounts,
  websiteOf,
} from './website-onboarding-world.ts';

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

describe.skipIf(serverUrl === undefined)('website answers behind the first-client gate', () => {
  it('with the gate shut, a client person’s website answers and submit are refused GATE_SHUT in plain words, and nothing is written', async () => {
    const answered = await freshClient('Gated Website');
    const fresh = await freshClient('Gated Website Fresh');
    const person = await clientPerson(answered.id);
    const newcomer = await clientPerson(fresh.id);
    await meetRequired(answered.id, { token: person.token });
    await shutGateOnPhoneAlerts();

    const before = await formsStored();
    for (const [clientId, token] of [
      [answered.id, person.token],
      [fresh.id, newcomer.token],
    ] as const) {
      for (const send of [
        // oxlint-disable-next-line no-await-in-loop -- each refusal measured alone
        async () => await webAnswer(clientId, PHONE, said('07 5550 0333'), { token }),
        async () => await webSubmit(clientId, { token }),
      ]) {
        // oxlint-disable-next-line no-await-in-loop -- each refusal measured alone
        const refused = await send();
        expect(outcome(refused).code, clientId).toBe('GATE_SHUT');
        expect(refused.body['names'], clientId).toEqual(['phone-alerts']);
        expect(refused.text, clientId).toMatch(/[A-Z][a-z]+ [a-z]+/u);
      }
    }
    expect(await formsStored()).toEqual(before);
    expect(await websiteCounts(fresh.id)).toEqual({ records: 0, links: 0 });
    expect((await websiteOf(answered.id, { token: person.token }))['submissions']).toEqual([]);
  });
});
