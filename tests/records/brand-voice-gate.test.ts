// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: #2715 S0-5 gate coverage: questionnaire.answer is classed client-data, and with the first-client gate shut on a real-data installation a client person's answer is GATE_SHUT naming the open item, writing nothing.
/* eslint-disable max-lines-per-function -- one suite on one world, its cases in order */
//
// S0-5 gate coverage for the brand voice questionnaire (#2715): `questionnaire.answer` writes
// client data, so the catalogue classes it `client-data`; on an installation holding real data
// with a gate item open, a client person's answer is refused GATE_SHUT in plain words, naming
// the open item, and nothing is written. Its own world, because the installation's mode is the
// database's. Every name is made up.

import { describe, expect, it } from 'vitest';
import { COMMAND_EFFECTS, classOf } from '../../packages/core-wire/src/index.ts';
import { GATE_ITEMS } from '../../packages/core-commands/src/index.ts';
import { gateRecordBody } from '../acceptance/role-case-gate-bodies.ts';
import { serverUrl } from '../acceptance/world.ts';
import { harness, outcome, useClientsWorld } from '../authority/c32-clients-world.ts';
import { freshClient } from './client-record-world.ts';
import {
  LINE,
  answer,
  answersOf,
  clientPerson,
  said,
  voiceCounts,
  voiceStored,
} from './brand-voice-world.ts';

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

describe.skipIf(serverUrl === undefined)('brand voice answers behind the first-client gate', () => {
  it('questionnaire.answer is classed client-data', () => {
    const effects: Readonly<Record<string, (typeof COMMAND_EFFECTS)['record.update']>> =
      COMMAND_EFFECTS;
    const declared = effects['questionnaire.answer'];
    expect(declared).toBeDefined();
    if (declared !== undefined) expect(classOf(declared)).toBe('client-data');
  });

  it('with the gate shut, a client person’s first and later answers are refused GATE_SHUT in plain words, and nothing is written', async () => {
    const answered = await freshClient('Gated Voice');
    const fresh = await freshClient('Gated Voice Fresh');
    const person = await clientPerson(answered.id);
    const newcomer = await clientPerson(fresh.id);
    const first = await answer(answered.id, LINE, said('Before The Gate'), { token: person.token });
    expect(outcome(first)).toEqual({ status: 200, code: 'ok' });
    await shutGateOnPhoneAlerts();

    const before = await voiceStored();
    for (const [clientId, token] of [
      [answered.id, person.token],
      [fresh.id, newcomer.token],
    ] as const) {
      // oxlint-disable-next-line no-await-in-loop -- each refusal measured alone
      const refused = await answer(clientId, LINE, said('Behind The Gate'), { token });
      expect(outcome(refused).code, clientId).toBe('GATE_SHUT');
      expect(refused.body['names'], clientId).toEqual(['phone-alerts']);
      expect(refused.text, clientId).toMatch(/[A-Z][a-z]+ [a-z]+/u);
    }
    expect(await voiceStored()).toEqual(before);
    expect(await voiceCounts(fresh.id)).toEqual({ records: 0, links: 0 });
    expect((await answersOf(answered.id, person.token))['answers']).toEqual({
      [LINE]: said('Before The Gate'),
    });
  });
});
