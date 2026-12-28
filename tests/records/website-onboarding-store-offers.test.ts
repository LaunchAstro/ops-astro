// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: A client's website prefill offers through questionnaire.get: offered from the same client's brand voice answers only, reading writes nothing, accepting one is an ordinary answer, and an answered or submitted question is never offered over.
//
// A client's website prefill offers read through `questionnaire.get`: they come from the same
// client's brand voice answers, reading them writes nothing, accepting one is an ordinary website
// answer, an answered or submitted question is never offered over, and an archived client is
// offered nothing. Every name and answer is made up.

import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { serverUrl } from '../acceptance/world.ts';
import { as, outcome, useClientsWorld } from '../authority/c32-clients-world.ts';
import { freshClient } from './client-record-world.ts';
import { answer, clientPerson, said } from './brand-voice-world.ts';
import {
  WEB_ABN,
  meetRequired,
  webAnswer,
  webSubmit,
  websiteCounts,
  websiteOf,
} from './website-onboarding-world.ts';

useClientsWorld();

const OK = { status: 200, code: 'ok' };
const VOICE_ABN = 'q_eb771b31ec63';

describe.skipIf(serverUrl === undefined)("a client's website prefill offers", () => {
  it("prefill offers come from the client's own brand voice answers, accepting one is an ordinary answer, and an answered or submitted question is never offered over", async () => {
    const client = await freshClient('Website Prefill');
    const person = await clientPerson(client.id);
    expect(
      outcome(
        await answer(client.id, VOICE_ABN, said('Yes', '12 100 000 691'), { token: person.token }),
      ),
    ).toEqual(OK);
    const offered = await websiteOf(client.id, { token: person.token });
    const offers = offered['offers'] as Record<string, Record<string, unknown>>;
    expect(offers[WEB_ABN]).toMatchObject({
      code: WEB_ABN,
      value: said('12100000691'),
      from: ['brand_voice'],
    });
    // Reading wrote nothing: no website record before the client answers.
    expect(await websiteCounts(client.id)).toEqual({ records: 0, links: 0 });

    const used = await webAnswer(client.id, WEB_ABN, offers[WEB_ABN]?.['value'], {
      token: person.token,
    });
    expect(outcome(used)).toEqual(OK);
    const after = await websiteOf(client.id, { token: person.token });
    expect((after['answers'] as Record<string, unknown>)[WEB_ABN]).toEqual(said('12100000691'));
    expect(after['offers'] as Record<string, unknown>).not.toHaveProperty(WEB_ABN);

    // Cleared after a submit that held it: still never offered over.
    await meetRequired(client.id, { token: person.token });
    expect(outcome(await webSubmit(client.id, { token: person.token }))).toEqual(OK);
    await webAnswer(client.id, WEB_ABN, said(''), { token: person.token });
    const cleared = await websiteOf(client.id, { token: person.token });
    expect(cleared['offers'] as Record<string, unknown>).not.toHaveProperty(WEB_ABN);
  });
});

describe.skipIf(serverUrl === undefined)("an archived client's website prefill offers", () => {
  it('an archived client is offered nothing, as no answer of theirs can be saved', async () => {
    const client = await freshClient('Website Prefill Archived');
    const person = await clientPerson(client.id);
    expect(
      outcome(
        await answer(client.id, VOICE_ABN, said('Yes', '12 100 000 691'), { token: person.token }),
      ),
    ).toEqual(OK);
    expect(
      outcome(await as('/client/archive', { operationId: randomUUID(), clientId: client.id })),
    ).toEqual(OK);
    const read = await websiteOf(client.id, { token: person.token });
    expect(read['archived']).toBe(true);
    expect(read['offers']).toEqual({});
  });
});
