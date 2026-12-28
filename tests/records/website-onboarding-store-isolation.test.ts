// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: Website onboarding isolation: two businesses and two clients with one grant each, plus a same-business wrong client and a read-only second person: through questionnaire.get, answer and submit for the website form, on the person route and the command line, nothing of another client is read, offered, listed, counted or changed, and a foreign client answers as an id naming nothing.
/* eslint-disable max-lines-per-function -- one suite on one world, its cases in order */
//
// Website onboarding isolation (security): two businesses and two clients, a client person at
// each holding the questionnaire keys at their own client only, and a second client in the first
// business. Each client's brand voice ABN and website phone hold a canary of their own. Through
// `questionnaire.get`, `questionnaire.answer` and `questionnaire.submit` for the website form,
// over the person route and the command line, nobody reads, lists, counts, changes or submits
// anything of another client, and a foreign client is answered exactly as an id naming nothing.
// The prefill offers a client reads come from that client's brand voice answers only. A second
// person at one client who holds only the read key reads and never writes. Every name is made up.

import { randomUUID } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import { serverUrl } from '../acceptance/world.ts';
import { harness, outcome, useClientsWorld } from '../authority/c32-clients-world.ts';
import { freshClient } from './client-record-world.ts';
import {
  answer,
  cliAs,
  cliCode,
  clientPerson,
  said,
  type ClientPerson,
} from './brand-voice-world.ts';
import {
  PHONE,
  WEBSITE,
  WEBSITE_VERSION,
  WEB_ABN,
  formsStored,
  meetRequired,
  webAnswer,
  webGet,
  webSubmit,
  websiteOf,
} from './website-onboarding-world.ts';

useClientsWorld();

const VOICE_ABN = 'q_eb771b31ec63';
const OK = { status: 200, code: 'ok' };

interface Side {
  readonly key: 'alpha' | 'bravo';
  readonly clientId: string;
  readonly person: ClientPerson;
  /** The client's phone, held in its website answers. */
  readonly canary: string;
  /** The client's ABN in its brand voice answers, and its digits as an offer reads them. */
  readonly abn: string;
  readonly digits: string;
}

let next = 0;

/** What a refusal or another client's read must never show of a client. */
const secrets = (one: Side): readonly string[] => [one.canary, one.abn, one.digits];

async function side(key: 'alpha' | 'bravo', name: string): Promise<Side> {
  const token = key === 'alpha' ? harness.world.ada.token : harness.world.bea.token;
  const { id } = await freshClient(name, token, key);
  const person = await clientPerson(id, ['read', 'write'], key);
  next += 1;
  const digits = `5300000000${next}`;
  const abn = `${digits.slice(0, 2)} ${digits.slice(2, 5)} ${digits.slice(5, 8)} ${digits.slice(8)}`;
  const canary = `CANARY-web-${key}-${randomUUID().slice(0, 8)}`;
  const options = { token: person.token, key };
  expect(outcome(await answer(id, VOICE_ABN, said('Yes', abn), options)), name).toEqual(OK);
  expect(outcome(await webAnswer(id, PHONE, said(canary), options)), name).toEqual(OK);
  return { key, clientId: id, person, canary, abn, digits };
}

describe.skipIf(serverUrl === undefined)('website-onboarding isolation', () => {
  let a: Side;
  let a2: Side;
  let b: Side;

  beforeAll(async () => {
    if (serverUrl === undefined) return;
    a = await side('alpha', 'Web Iso Alpha One');
    a2 = await side('alpha', 'Web Iso Alpha Two');
    b = await side('bravo', 'Web Iso Bravo');
  }, 120_000);

  const crossings = (): readonly (readonly [string, Side, Side])[] => [
    ['alpha person, bravo client', a, b],
    ['bravo person, alpha client', b, a],
    ['alpha person, the other alpha client', a, a2],
    ['other alpha person, the first alpha client', a2, a],
  ];

  it("each person reads their own website answers and offers only: the other clients' answers and brand voice are not read, offered, listed or counted", async () => {
    for (const [mine, others] of [
      [a, [a2, b]],
      [a2, [a, b]],
      [b, [a, a2]],
    ] as const) {
      // oxlint-disable-next-line no-await-in-loop -- one person after another
      const read = await websiteOf(mine.clientId, { token: mine.person.token, key: mine.key });
      expect(read).toMatchObject({ clientId: mine.clientId, form: WEBSITE });
      expect(read['answers']).toEqual({ [PHONE]: said(mine.canary) });
      const offers = read['offers'] as Record<string, Record<string, unknown>>;
      expect(offers[WEB_ABN]?.['value']).toEqual(said(mine.digits));
      const text = JSON.stringify(read);
      for (const other of others)
        for (const secret of [...secrets(other), other.clientId])
          expect(text).not.toContain(secret);
    }
  });

  it("another client's website questionnaire answers NOT_FOUND, exactly as an id naming nothing, on the person route and the command line", async () => {
    for (const [name, caller, target] of crossings()) {
      const options = { token: caller.person.token, key: caller.key };
      // oxlint-disable-next-line no-await-in-loop -- one crossing after another
      const foreign = await webGet(target.clientId, options);
      const fake = randomUUID();
      // oxlint-disable-next-line no-await-in-loop -- its twin with a fabricated id
      const nothing = await webGet(fake, options);
      expect(outcome(foreign), name).toEqual({ status: 404, code: 'NOT_FOUND' });
      expect(foreign.text.replaceAll(target.clientId, 'ID'), name).toBe(
        nothing.text.replaceAll(fake, 'ID'),
      );
      for (const secret of secrets(target)) expect(foreign.text, name).not.toContain(secret);
      // oxlint-disable-next-line no-await-in-loop -- the command line, the same caller
      const cli = await cliAs(caller.person.token, caller.key).run('questionnaire.get', {
        form: WEBSITE,
        clientId: target.clientId,
      });
      expect([cli.status, cliCode(cli)], name).toEqual([404, 'NOT_FOUND']);
      expect(JSON.stringify(cli.body), name).not.toContain(target.canary);
    }
  });

  it('a website answer or submit for another client is refused as an id naming nothing is, on the person route and the command line, and nothing changes', async () => {
    await meetRequired(a.clientId, { token: a.person.token, key: 'alpha' }, [PHONE]);
    await meetRequired(b.clientId, { token: b.person.token, key: 'bravo' }, [PHONE]);
    const before = await formsStored();
    for (const [name, caller, target] of crossings()) {
      const options = { token: caller.person.token, key: caller.key };
      const fake = randomUUID();
      for (const send of [
        async (clientId: string) => await webAnswer(clientId, PHONE, said('Overwritten'), options),
        async (clientId: string) => await webSubmit(clientId, options),
      ]) {
        // oxlint-disable-next-line no-await-in-loop -- one crossing after another
        const foreign = await send(target.clientId);
        // oxlint-disable-next-line no-await-in-loop -- its twin with a fabricated id
        const nothing = await send(fake);
        expect(foreign.status, name).toBeGreaterThanOrEqual(400);
        expect(foreign.text.replaceAll(target.clientId, 'ID'), name).toBe(
          nothing.text.replaceAll(fake, 'ID'),
        );
        for (const secret of secrets(target)) expect(foreign.text, name).not.toContain(secret);
      }
      // oxlint-disable-next-line no-await-in-loop -- the command line, the same caller
      const cli = await cliAs(caller.person.token, caller.key).run('questionnaire.answer', {
        operationId: randomUUID(),
        form: WEBSITE,
        clientId: target.clientId,
        version: WEBSITE_VERSION,
        questionCode: PHONE,
        value: said('Overwritten'),
      });
      expect(cli.status, name).toBeGreaterThanOrEqual(400);
    }
    expect(await formsStored()).toEqual(before);
  });

  it('a second person at the client holding only the read key reads its website answers and offers, and neither answers nor submits', async () => {
    const reader = await clientPerson(a.clientId, ['read']);
    const read = await websiteOf(a.clientId, { token: reader.token });
    expect(read['answers']).toEqual(expect.objectContaining({ [PHONE]: said(a.canary) }));
    const before = await formsStored();
    for (const refused of [
      await webAnswer(a.clientId, PHONE, said('Overwritten'), { token: reader.token }),
      await webSubmit(a.clientId, { token: reader.token }),
    ])
      expect(refused.status).toBeGreaterThanOrEqual(400);
    expect(await formsStored()).toEqual(before);
  });

  it("a person of one business is not a person of the other: the other business's route refuses the website read and answer", async () => {
    const before = await formsStored();
    const read = await webGet(b.clientId, { token: a.person.token, key: 'bravo' });
    const write = await webAnswer(b.clientId, PHONE, said('Overwritten'), {
      token: a.person.token,
      key: 'bravo',
    });
    for (const refused of [read, write]) {
      expect(refused.status).toBeGreaterThanOrEqual(400);
      for (const secret of secrets(b)) expect(refused.text).not.toContain(secret);
    }
    expect(await formsStored()).toEqual(before);
  });
});
