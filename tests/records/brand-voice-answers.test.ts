// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: #2715: a client person saves a brand voice answer at their own client and reads it back, the client record names the brand voice record; a resend of one operation writes nothing, a second value replaces the first with both in the field change history; an invalid answer, unknown question or version is VOICE_ANSWER_REFUSED naming the question, and an archived client reads but refuses an answer, each writing nothing.
/* eslint-disable max-lines-per-function -- one suite on one world, its cases in order */
//
// A client's brand voice answers saved on the client's record (#2715, spec #2712): a client
// person holding `questionnaire:write` at their own client saves an answer and reads it back
// through `questionnaire.get`, and the client record read names the brand voice record. A
// resend of one operation changes nothing; a second value replaces the first and the engine's
// field change history keeps both. An invalid answer, text Postgres cannot keep among them,
// is refused naming its question, never repeating the value, and writes nothing; an archived
// client's answers read but do not change. Every name and answer is made up.

import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { serverUrl } from '../acceptance/world.ts';
import { as, harness, outcome, useClientsWorld } from '../authority/c32-clients-world.ts';
import { freshClient, getRecord } from './client-record-world.ts';
import {
  LINE,
  PICK,
  PICK_OPTION,
  VERSION,
  answer,
  answersOf,
  clientPerson,
  historyOf,
  questionnaire,
  said,
  voiceCounts,
  voiceStored,
} from './brand-voice-world.ts';

useClientsWorld();

const OK = { status: 200, code: 'ok' };
/** A value no refusal may repeat, and the v5 tick-box, yes-or-no and scale questions. */
const CANARY = 'opt_CANARY_PRIVATE_ANSWER';
const TICK = 'q_7ae636034949';
const YES_NO = 'q_358ebad9bb6a';
const SCALE = 'q_5ff15c0dfb3e';
const detail = (body: Record<string, unknown>): Record<string, unknown> =>
  (body['detail'] ?? {}) as Record<string, unknown>;

describe.skipIf(serverUrl === undefined)("a client's brand voice answers", () => {
  it('a client person saves an answer at their own client and reads it back; the client record names the brand voice record', async () => {
    const client = await freshClient('Voice Bakery');
    const person = await clientPerson(client.id);
    expect((await answersOf(client.id, person.token))['recordId']).toBeNull();

    const saved = await answer(client.id, LINE, said('Made-up Bakery'), { token: person.token });
    expect(outcome(saved)).toEqual(OK);
    const recordId = String(detail(saved.body)['recordId']);
    expect(detail(saved.body)).toMatchObject({ clientId: client.id, questionCode: LINE });

    const read = await answersOf(client.id, person.token);
    expect(read).toMatchObject({
      clientId: client.id,
      version: VERSION,
      archived: false,
      recordId,
      answers: { [LINE]: said('Made-up Bakery') },
    });
    expect((read['progress'] as Record<string, unknown>)['answered']).toBe(1);

    const record = await getRecord(client.id);
    expect(outcome(record)).toEqual(OK);
    expect(record.body['brandVoiceRecordId']).toBe(recordId);
    expect(await voiceCounts(client.id)).toEqual({ records: 1, links: 1 });
  });

  it('a resend of one operation changes nothing; a second value replaces the first and the history keeps both', async () => {
    const client = await freshClient('Voice Plumbing');
    const person = await clientPerson(client.id);
    const operationId = randomUUID();
    const first = await answer(client.id, LINE, said('First Name Co'), {
      token: person.token,
      operationId,
    });
    expect(outcome(first)).toEqual(OK);
    const recordId = String(detail(first.body)['recordId']);

    const before = await voiceStored();
    const again = await answer(client.id, LINE, said('First Name Co'), {
      token: person.token,
      operationId,
    });
    expect(outcome(again)).toEqual(OK);
    expect(again.body['recordId']).toBe(first.body['recordId']);
    expect(again.body['revision']).toBe(first.body['revision']);
    expect(await voiceStored()).toEqual(before);

    const second = await answer(client.id, LINE, said('Second Name Co'), { token: person.token });
    expect(outcome(second)).toEqual(OK);
    expect((await answersOf(client.id, person.token))['answers']).toEqual({
      [LINE]: said('Second Name Co'),
    });
    expect(await historyOf(recordId, LINE)).toEqual([
      expect.objectContaining({
        old_value: null,
        new_value: said('First Name Co'),
        actor: person.actorId,
      }),
      expect.objectContaining({
        old_value: said('First Name Co'),
        new_value: said('Second Name Co'),
        actor: person.actorId,
      }),
    ]);
    expect(await voiceCounts(client.id)).toEqual({ records: 1, links: 1 });
  });

  it.each([
    ['an unknown option code', PICK, said('opt_not_a_choice'), VERSION, PICK],
    ['an answer of the wrong shape', PICK, said([PICK_OPTION]), VERSION, PICK],
    ['a value that is not an answer', LINE, 'Just text', VERSION, LINE],
    ['an unknown question code', 'q_000000000000', said('Anything'), VERSION, 'q_000000000000'],
    ['an unknown questionnaire version', LINE, said('Anything'), 'voice-1999-01-01-v1', LINE],
  ])(
    '%s is refused naming the question, and nothing is written',
    async (_name, code, value, version, named) => {
      const client = await freshClient('Voice Refused');
      const person = await clientPerson(client.id);
      const before = await voiceStored();
      const refused = await answer(client.id, code, value, { token: person.token, version });
      expect(outcome(refused)).toEqual({ status: 422, code: 'VOICE_ANSWER_REFUSED' });
      expect(refused.body['names']).toEqual([named]);
      expect(refused.text).toContain(named);
      expect(await voiceStored()).toEqual(before);
      expect(await voiceCounts(client.id)).toEqual({ records: 0, links: 0 });
    },
  );

  it.each([
    ['a pick-one option', PICK, said(CANARY)],
    ['a tick-box option', TICK, said([CANARY])],
    ['a yes-or-no answer', YES_NO, said(CANARY)],
    ['a scale answer', SCALE, said(CANARY)],
  ])(
    '%s that is refused names its question and never repeats the value sent',
    async (_name, code, value) => {
      const client = await freshClient('Voice Unechoed');
      const person = await clientPerson(client.id);
      const refused = await answer(client.id, code, value, { token: person.token });
      expect(outcome(refused)).toEqual({ status: 422, code: 'VOICE_ANSWER_REFUSED' });
      expect(refused.body['names']).toEqual([code]);
      expect(refused.text).not.toContain(CANARY);
    },
  );

  it.each([
    ['a NUL in the main answer', said('Made-up\u0000Co')],
    ['an unpaired high surrogate in the follow-up', said('Made-up Co', 'Half \uD800 a pair')],
    ['a NUL in the note', said('Made-up Co', '', 'Note\u0000')],
    ['an unpaired low surrogate in the main answer', said('Row \uDC00 alone')],
  ])('%s is refused naming the question, and nothing is written', async (_name, value) => {
    const client = await freshClient('Voice Unkept');
    const person = await clientPerson(client.id);
    const before = await voiceStored();
    const refused = await answer(client.id, LINE, value, { token: person.token });
    expect(outcome(refused)).toEqual({ status: 422, code: 'VOICE_ANSWER_REFUSED' });
    expect(refused.body['names']).toEqual([LINE]);
    expect(await voiceStored()).toEqual(before);
    expect(await voiceCounts(client.id)).toEqual({ records: 0, links: 0 });
  });

  it('an archived client: its answers read, and an answer is refused CLIENT_ARCHIVED writing nothing', async () => {
    const client = await freshClient('Voice Closed');
    const person = await clientPerson(client.id);
    expect(
      outcome(await answer(client.id, LINE, said('Closed Shop'), { token: person.token })),
    ).toEqual(OK);
    const archived = await as('/client/archive', {
      operationId: randomUUID(),
      clientId: client.id,
    });
    expect(outcome(archived)).toEqual(OK);

    const read = await answersOf(client.id, person.token);
    expect(read).toMatchObject({ archived: true, answers: { [LINE]: said('Closed Shop') } });
    const before = await voiceStored();
    const refused = await answer(client.id, LINE, said('Reopened Shop'), { token: person.token });
    expect(outcome(refused)).toEqual({ status: 409, code: 'CLIENT_ARCHIVED' });
    expect(await voiceStored()).toEqual(before);
    expect(outcome(await questionnaire(client.id))).toEqual(OK);
  });

  it('the owner reads a client with no answers yet: no record, nothing answered', async () => {
    const client = await freshClient('Voice Empty');
    const read = await answersOf(client.id, harness.world.ada.token);
    expect(read).toMatchObject({ recordId: null, answers: {}, version: VERSION });
    expect(await voiceCounts(client.id)).toEqual({ records: 0, links: 0 });
  });
});
