// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: #2715: questionnaire:write is a client person's at their own client: a teammate with record:write and a reader are refused, Settings ▸ Access gives read and never write; a caller holding the read key nowhere is SCOPE_NOT_GRANTED; an agent never answers and reads only inside a delegation minted for that client's record.
/* eslint-disable max-lines-per-function -- one suite on one world, its cases in order */
//
// Who may answer and read a client's brand voice questionnaire (#2715, spec #2712).
// `questionnaire:write` is a client person's, on their own client: a teammate holding
// `record:write` is refused, as is a person holding only `questionnaire:read`. An agent never
// answers, on any route, and reads only inside a delegation minted for that client's record,
// on its person's grant at that client.
// Each refusal writes nothing. Every name and answer is made up.

import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { serverUrl } from '../acceptance/world.ts';
import {
  give,
  harness,
  outcome,
  rowsOf,
  tia,
  tiaToken,
  useClientsWorld,
} from '../authority/c32-clients-world.ts';
import { freshClient, standingCredential } from './client-record-world.ts';
import { assessProvider, bindProvider, permitClient } from './agent-client-provider-world.ts';
import {
  LINE,
  answer,
  answersOf,
  asAgent,
  clientPerson,
  grantAtClient,
  grantWide,
  lapseGrant,
  questionnaire,
  said,
  voiceDelegation,
  voiceStored,
} from './brand-voice-world.ts';

useClientsWorld();

const OK = { status: 200, code: 'ok' };

describe.skipIf(serverUrl === undefined)('who answers a brand voice questionnaire', () => {
  it('a teammate holding record:write but not questionnaire:write is refused, and nothing is written', async () => {
    const client = await freshClient('Voice Teammate');
    await grantAtClient(tia, client.id, 'record', 'write');
    const before = await voiceStored();
    const refused = await answer(client.id, LINE, said('Teammate Words'), { token: tiaToken });
    expect(outcome(refused)).toEqual({ status: 403, code: 'SCOPE_NOT_GRANTED' });
    expect(await voiceStored()).toEqual(before);
  });

  it('Settings ▸ Access gives questionnaire:read at a client and never questionnaire:write', async () => {
    const client = await freshClient('Voice Access');
    const read = await give({
      holderId: tia.personId,
      collection: 'questionnaire',
      action: 'read',
      clientId: client.id,
    });
    expect(outcome(read)).toEqual(OK);
    const before = await rowsOf(harness.world.alpha);
    const write = await give({
      holderId: tia.personId,
      collection: 'questionnaire',
      action: 'write',
      clientId: client.id,
    });
    expect(outcome(write)).toEqual({ status: 422, code: 'FIELD_VALUE_INVALID' });
    expect(await rowsOf(harness.world.alpha)).toEqual(before);
  });

  it('a client person holding questionnaire:read only reads, and is refused an answer', async () => {
    const client = await freshClient('Voice Reader');
    const reader = await clientPerson(client.id, ['read']);
    expect(outcome(await questionnaire(client.id, reader.token))).toEqual(OK);
    const before = await voiceStored();
    const refused = await answer(client.id, LINE, said('Reader Words'), { token: reader.token });
    expect(outcome(refused)).toEqual({ status: 403, code: 'SCOPE_NOT_GRANTED' });
    expect(await voiceStored()).toEqual(before);
  });

  it('a teammate granted questionnaire:read at one client reads it, and another client answers NOT_FOUND', async () => {
    const granted = await freshClient('Voice Granted');
    const other = await freshClient('Voice Other');
    await grantAtClient(tia, granted.id, 'questionnaire', 'read');
    expect(outcome(await questionnaire(granted.id, tiaToken))).toEqual(OK);
    expect(outcome(await questionnaire(other.id, tiaToken))).toEqual({
      status: 404,
      code: 'NOT_FOUND',
    });
  });
  it('a teammate holding questionnaire:read nowhere is SCOPE_NOT_GRANTED, for a real client and a made-up id alike', async () => {
    const client = await freshClient('Voice No Key');
    const mia = harness.world.mia.token;
    const real = await questionnaire(client.id, mia);
    const fake = randomUUID();
    const made = await questionnaire(fake, mia);
    expect(outcome(real)).toEqual({ status: 403, code: 'SCOPE_NOT_GRANTED' });
    expect(real.text.replaceAll(client.id, 'ID')).toBe(made.text.replaceAll(fake, 'ID'));
  });
});

describe.skipIf(serverUrl === undefined)('an agent and a brand voice questionnaire', () => {
  it('an agent is refused an answer, under a delegation for that client or none, and nothing is written', async () => {
    const client = await freshClient('Voice Agent Write');
    const delegation = await voiceDelegation(client.id, 'voice_write', ['read', 'write']);
    const before = await voiceStored();
    const body = { clientId: client.id, version: 'v', questionCode: LINE, value: said('Agent') };
    for (const credential of [delegation, undefined]) {
      // oxlint-disable-next-line no-await-in-loop -- one route after another
      const refused = await asAgent('/questionnaire/answer', body, credential);
      expect(outcome(refused), String(credential)).toEqual({
        status: 403,
        code: 'DELEGATION_EXCLUDES_OPERATION',
      });
    }
    expect(await voiceStored()).toEqual(before);
  });

  it('an agent reads inside a delegation minted for that client, and the answers are the ones held', async () => {
    const client = await freshClient('Voice Agent Read');
    await bindProvider('claude');
    await assessProvider('claude');
    await permitClient(client.id);
    const person = await clientPerson(client.id);
    expect(
      outcome(await answer(client.id, LINE, said('Agent Reads This'), { token: person.token })),
    ).toEqual(OK);
    const delegation = await voiceDelegation(client.id, 'voice_read');
    const read = await asAgent('/questionnaire/get', { clientId: client.id }, delegation);
    expect(outcome(read)).toEqual(OK);
    const detail = (read.body['detail'] ?? {}) as Record<string, unknown>;
    expect(detail['questionnaire']).toEqual(await answersOf(client.id));
  });

  it('an agent reads under a delegation whose person holds questionnaire:read at that client alone, and is narrowed at a client they hold nothing at', async () => {
    const client = await freshClient('Voice Agent Party');
    await permitClient(client.id);
    const other = await freshClient('Voice Agent Party Other');
    const person = await clientPerson(client.id);
    expect(
      outcome(await answer(client.id, LINE, said('Party Read'), { token: person.token })),
    ).toEqual(OK);
    await grantAtClient(tia, client.id, 'questionnaire', 'read');
    const wide = await grantWide(tia, 'questionnaire', 'read');
    const mine = await voiceDelegation(client.id, 'voice_party', ['read'], tia.personId);
    const theirs = await voiceDelegation(other.id, 'voice_party_other', ['read'], tia.personId);
    await lapseGrant(wide);

    const read = await asAgent('/questionnaire/get', { clientId: client.id }, mine);
    expect(outcome(read)).toEqual(OK);
    const detail = (read.body['detail'] ?? {}) as Record<string, unknown>;
    expect(detail['questionnaire']).toEqual(await answersOf(client.id));
    const refused = await asAgent('/questionnaire/get', { clientId: other.id }, theirs);
    expect(outcome(refused)).toEqual({ status: 403, code: 'DELEGATION_NARROWED' });
    expect(refused.text).not.toContain('"questionnaire"');
  });

  it('an agent is refused at a client whose delegating person holds questionnaire:read only at another client of the same business, and reaches that other client through no delegation of the first', async () => {
    const client = await freshClient('Voice Agent Asked');
    const sibling = await freshClient('Voice Agent Sibling');
    const person = await clientPerson(sibling.id);
    expect(
      outcome(await answer(sibling.id, LINE, said('Sibling Words'), { token: person.token })),
    ).toEqual(OK);
    await grantAtClient(tia, sibling.id, 'questionnaire', 'read');
    const wide = await grantWide(tia, 'questionnaire', 'read');
    const forClient = await voiceDelegation(client.id, 'voice_asked', ['read'], tia.personId);
    await lapseGrant(wide);

    const cases = [
      ['the delegation’s own client', client.id, 'DELEGATION_NARROWED'],
      ['the sibling the person’s grant reaches', sibling.id, 'DELEGATION_OUT_OF_PURPOSE'],
    ] as const;
    for (const [name, clientId, code] of cases) {
      // oxlint-disable-next-line no-await-in-loop -- one client after another
      const refused = await asAgent('/questionnaire/get', { clientId }, forClient);
      expect(outcome(refused), name).toEqual({ status: 403, code });
      expect(refused.text, name).not.toContain('Sibling Words');
      expect(refused.text, name).not.toContain(sibling.id);
    }
  });

  it("outside its delegation an agent reads nothing: another client's, a task's delegation, a standing credential", async () => {
    const client = await freshClient('Voice Agent Mine');
    const other = await freshClient('Voice Agent Other');
    const mine = await voiceDelegation(client.id, 'voice_mine');
    const forTask = await voiceDelegation(harness.alphaTask.id, 'voice_task');
    const standing = await standingCredential();
    const cases = [
      ['delegation for another client', other.id, mine, undefined, 'DELEGATION_OUT_OF_PURPOSE'],
      ['delegation for a task', client.id, forTask, undefined, 'DELEGATION_OUT_OF_PURPOSE'],
      ['standing credential', client.id, undefined, standing, 'DELEGATION_EXCLUDES_OPERATION'],
    ] as const;
    for (const [name, clientId, delegation, token, code] of cases) {
      // oxlint-disable-next-line no-await-in-loop -- one credential after another
      const refused = await asAgent('/questionnaire/get', { clientId }, delegation, token);
      expect(outcome(refused), name).toEqual({ status: 403, code });
      expect(refused.text, name).not.toContain('"questionnaire"');
    }
  });
});
