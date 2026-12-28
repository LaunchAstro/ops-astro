// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: #2715 brand-voice isolation: two businesses and two clients with one grant each, plus a same-business wrong client: through questionnaire.get and questionnaire.answer, on the person route and the command line, nothing of the other is read, listed, counted or changed, and a foreign client answers as an id naming nothing.
/* eslint-disable max-lines-per-function -- one suite on one world, its cases in order */
//
// Brand voice isolation (#2715, spec #2712, security): two businesses and two clients, a
// client person at each holding the questionnaire keys at their own client only, and a second
// client in the first business. Through `questionnaire.get` and `questionnaire.answer`, over
// the person route and through the shipped command line, neither person reads, lists, counts
// or changes anything of the other's client, nor of the other client in their own business.
// A foreign client is answered exactly as an id that names nothing. Every name is made up.

import { randomUUID } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import { serverUrl } from '../acceptance/world.ts';
import { harness, outcome, useClientsWorld } from '../authority/c32-clients-world.ts';
import { freshClient } from './client-record-world.ts';
import {
  LINE,
  VERSION,
  answer,
  answersOf,
  cliAs,
  cliCode,
  clientPerson,
  questionnaire,
  said,
  voiceStored,
  type ClientPerson,
} from './brand-voice-world.ts';

useClientsWorld();

const CANARY_A = `CANARY-voice-alpha-${randomUUID().slice(0, 8)}`;
const CANARY_A2 = `CANARY-voice-alpha-two-${randomUUID().slice(0, 8)}`;
const CANARY_B = `CANARY-voice-bravo-${randomUUID().slice(0, 8)}`;

interface Side {
  readonly key: 'alpha' | 'bravo';
  readonly clientId: string;
  readonly person: ClientPerson;
  readonly canary: string;
}

async function side(key: 'alpha' | 'bravo', name: string, canary: string): Promise<Side> {
  const token = key === 'alpha' ? harness.world.ada.token : harness.world.bea.token;
  const { id } = await freshClient(name, token, key);
  const person = await clientPerson(id, ['read', 'write'], key);
  const saved = await answer(id, LINE, said(canary), { token: person.token, key });
  expect(outcome(saved), `${name}'s first answer`).toEqual({ status: 200, code: 'ok' });
  return { key, clientId: id, person, canary };
}

describe.skipIf(serverUrl === undefined)('brand-voice isolation', () => {
  let a: Side;
  let a2: Side;
  let b: Side;

  beforeAll(async () => {
    if (serverUrl === undefined) return;
    a = await side('alpha', 'Iso Alpha One', CANARY_A);
    a2 = await side('alpha', 'Iso Alpha Two', CANARY_A2);
    b = await side('bravo', 'Iso Bravo', CANARY_B);
  }, 120_000);

  /** Each caller and the client of another business, then of another client in its own. */
  const crossings = (): readonly (readonly [string, Side, Side])[] => [
    ['alpha person, bravo client', a, b],
    ['bravo person, alpha client', b, a],
    ['alpha person, the other alpha client', a, a2],
    ['other alpha person, the first alpha client', a2, a],
  ];

  it('each person reads their own answers only: the other clients are not read, listed or counted', async () => {
    for (const [mine, others] of [
      [a, [a2, b]],
      [a2, [a, b]],
      [b, [a, a2]],
    ] as const) {
      // oxlint-disable-next-line no-await-in-loop -- one person after another
      const read = await answersOf(mine.clientId, mine.person.token, mine.key);
      expect(read['clientId']).toBe(mine.clientId);
      expect(read['answers']).toEqual({ [LINE]: said(mine.canary) });
      expect((read['progress'] as Record<string, unknown>)['answered']).toBe(1);
      const text = JSON.stringify(read);
      for (const other of others) {
        expect(text).not.toContain(other.canary);
        expect(text).not.toContain(other.clientId);
      }
    }
  });

  it("another client's questionnaire answers NOT_FOUND, exactly as an id naming nothing, on the person route and the command line", async () => {
    for (const [name, caller, target] of crossings()) {
      // oxlint-disable-next-line no-await-in-loop -- one crossing after another
      const foreign = await questionnaire(target.clientId, caller.person.token, caller.key);
      const fake = randomUUID();
      // oxlint-disable-next-line no-await-in-loop -- its twin with a fabricated id
      const nothing = await questionnaire(fake, caller.person.token, caller.key);
      expect(outcome(foreign), name).toEqual({ status: 404, code: 'NOT_FOUND' });
      expect(foreign.text.replaceAll(target.clientId, 'ID'), name).toBe(
        nothing.text.replaceAll(fake, 'ID'),
      );
      expect(foreign.text, name).not.toContain(target.canary);
      // oxlint-disable-next-line no-await-in-loop -- the command line, the same caller
      const cli = await cliAs(caller.person.token, caller.key).run('questionnaire.get', {
        clientId: target.clientId,
      });
      expect([cli.status, cliCode(cli)], name).toEqual([404, 'NOT_FOUND']);
      expect(JSON.stringify(cli.body), name).not.toContain(target.canary);
    }
  });

  it('an answer to another client is refused as an id naming nothing is, on the person route and the command line, and nothing changes', async () => {
    const before = await voiceStored();
    for (const [name, caller, target] of crossings()) {
      const body = { token: caller.person.token, key: caller.key };
      // oxlint-disable-next-line no-await-in-loop -- one crossing after another
      const foreign = await answer(target.clientId, LINE, said('Overwritten'), body);
      const fake = randomUUID();
      // oxlint-disable-next-line no-await-in-loop -- its twin with a fabricated id
      const nothing = await answer(fake, LINE, said('Overwritten'), body);
      expect(foreign.status, name).toBeGreaterThanOrEqual(400);
      expect(foreign.text.replaceAll(target.clientId, 'ID'), name).toBe(
        nothing.text.replaceAll(fake, 'ID'),
      );
      expect(foreign.text, name).not.toContain(target.canary);
      // oxlint-disable-next-line no-await-in-loop -- the command line, the same caller
      const cli = await cliAs(caller.person.token, caller.key).run('questionnaire.answer', {
        operationId: randomUUID(),
        clientId: target.clientId,
        version: VERSION,
        questionCode: LINE,
        value: said('Overwritten'),
      });
      expect([cli.status, cliCode(cli)], name).toEqual([foreign.status, foreign.code]);
    }
    expect(await voiceStored()).toEqual(before);
    for (const one of [a, a2, b]) {
      // oxlint-disable-next-line no-await-in-loop -- each client's answers, unchanged
      expect((await answersOf(one.clientId, one.person.token, one.key))['answers']).toEqual({
        [LINE]: said(one.canary),
      });
    }
  });

  it("a person of one business is not a person of the other: the other business's route refuses both commands", async () => {
    const before = await voiceStored();
    const read = await questionnaire(b.clientId, a.person.token, 'bravo');
    const write = await answer(b.clientId, LINE, said('Overwritten'), {
      token: a.person.token,
      key: 'bravo',
    });
    for (const refused of [read, write]) {
      expect(refused.status).toBeGreaterThanOrEqual(400);
      expect(refused.text).not.toContain(CANARY_B);
    }
    expect(outcome(write)).toEqual(outcome(read));
    expect(await voiceStored()).toEqual(before);
  });
});
