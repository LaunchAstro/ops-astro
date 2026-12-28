// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: A client's website onboarding answers: saved, submitted and read back by form on their own record, the brand voice answers unchanged; submit refused with the count while a required question is unmet, a link met by a valid link or its fallback; archived refused; a resend does nothing more.
/* eslint-disable max-lines-per-function -- one suite on one world, its cases in order */
//
// A client's website onboarding answers on the client's record. The questionnaire commands
// take a form: `website_onboarding` saves, submits and reads the website answers, which sit on
// their own record linked to the client, and the brand voice answers are left as they were.
// Submitting needs every shown required question met, a link question by a valid link on its
// hosts or by its fallback, and is refused with the count still needed otherwise. An archived
// client's website answers read and do not change, and a resend of one operation does nothing
// more. Every name and answer is made up.

import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { serverUrl } from '../acceptance/world.ts';
import { as, detailOf, harness, outcome, useClientsWorld } from '../authority/c32-clients-world.ts';
import { freshClient } from './client-record-world.ts';
import { WEBSITE_V1 } from '../../packages/core-records/src/voice/index.ts';
import { LINE, answer, answersOf, clientPerson, said } from './brand-voice-world.ts';
import {
  LOGO_LINK,
  LOGO_NONE,
  PHONE,
  WEBSITE,
  WEBSITE_VERSION,
  formSubmissions,
  formsStored,
  meetRequired,
  webAnswer,
  webGet,
  webSubmit,
  websiteCounts,
  websiteOf,
} from './website-onboarding-world.ts';

useClientsWorld();

const OK = { status: 200, code: 'ok' };

describe.skipIf(serverUrl === undefined)("a client's website onboarding answers", () => {
  it('a client person granted at the client saves and submits website answers, reads them back by form, and the brand voice answers are unchanged', async () => {
    const client = await freshClient('Website Saves');
    const person = await clientPerson(client.id);
    const voice = await answer(client.id, LINE, said('Made-up Voice Co'), { token: person.token });
    expect(outcome(voice)).toEqual(OK);
    const voiceBefore = await answersOf(client.id, person.token);

    const saved = await webAnswer(client.id, PHONE, said('07 5550 0111'), { token: person.token });
    expect(outcome(saved)).toEqual(OK);
    expect(detailOf(saved)).toMatchObject({
      clientId: client.id,
      form: WEBSITE,
      version: WEBSITE_VERSION,
      questionCode: PHONE,
    });
    expect(await websiteCounts(client.id)).toEqual({ records: 1, links: 1 });

    const read = await websiteOf(client.id, { token: person.token });
    expect(read).toMatchObject({
      clientId: client.id,
      form: WEBSITE,
      version: WEBSITE_VERSION,
      archived: false,
      answers: { [PHONE]: said('07 5550 0111') },
    });
    expect(read['shows']).toContain(PHONE);
    expect(read['answers']).not.toHaveProperty(LINE);

    await meetRequired(client.id, { token: person.token });
    const submitted = await webSubmit(client.id, { token: person.token });
    expect(outcome(submitted)).toEqual(OK);
    expect(detailOf(submitted)).toMatchObject({
      clientId: client.id,
      form: WEBSITE,
      version: WEBSITE_VERSION,
    });
    expect(await formSubmissions(client.id, WEBSITE)).toBe(1);
    expect(await formSubmissions(client.id, 'brand_voice')).toBe(0);
    const after = await websiteOf(client.id, { token: person.token, snapshots: true });
    const listed = after['submissions'] as readonly Record<string, unknown>[];
    expect(listed).toHaveLength(1);
    expect(listed[0]).toMatchObject({ version: WEBSITE_VERSION, answers: after['answers'] });
    expect((after['progress'] as Record<string, unknown>)['ready']).toBe(true);

    // The brand voice form, read by default and by name, is as it was, and lists no website submit.
    expect(await answersOf(client.id, person.token)).toEqual(voiceBefore);
    const named = await as(
      '/questionnaire/get',
      { clientId: client.id, form: 'brand_voice' },
      person.token,
      'alpha',
    );
    expect(named.body['questionnaire']).toEqual(voiceBefore);
  });

  it('a submit is refused while a required question is unmet, naming the count, and writes nothing; a valid link or its fallback meets a link question', async () => {
    const client = await freshClient('Website Short');
    const person = await clientPerson(client.id);
    await meetRequired(client.id, { token: person.token }, [LOGO_LINK]);
    const before = await formsStored();
    const short = await webSubmit(client.id, { token: person.token });
    expect(outcome(short)).toEqual({ status: 409, code: 'VOICE_NOT_READY' });
    expect(short.text).toMatch(/Answer 1 more required question/u);
    expect(await formsStored()).toEqual(before);

    // A link on a host the question does not take meets nothing.
    expect(
      outcome(
        await webAnswer(client.id, LOGO_LINK, said('https://madeup.example/logo.png'), {
          token: person.token,
        }),
      ),
    ).toEqual(OK);
    expect(outcome(await webSubmit(client.id, { token: person.token })).code).toBe(
      'VOICE_NOT_READY',
    );
    // Its fallback meets it.
    const fallback = await webGet(client.id, { token: person.token });
    expect((fallback.body['questionnaire'] as Record<string, unknown>)['shows']).toContain(
      LOGO_NONE,
    );
    const noLogo = await webAnswer(
      client.id,
      LOGO_NONE,
      said(
        WEBSITE_V1.questions.find((question) => question.code === LOGO_NONE)?.options[0]?.code ??
          '',
      ),
      { token: person.token },
    );
    expect(outcome(noLogo)).toEqual(OK);
    expect(outcome(await webSubmit(client.id, { token: person.token }))).toEqual(OK);
    // And so does a valid link, on a second client.
    const other = await freshClient('Website Link');
    const otherPerson = await clientPerson(other.id);
    await meetRequired(other.id, { token: otherPerson.token }, [LOGO_LINK]);
    await webAnswer(other.id, LOGO_LINK, said('https://www.dropbox.com/s/madeup/logo.png'), {
      token: otherPerson.token,
    });
    expect(outcome(await webSubmit(other.id, { token: otherPerson.token }))).toEqual(OK);
  });

  it("an archived client's website answers read and are neither saved nor submitted", async () => {
    const client = await freshClient('Website Archived');
    const person = await clientPerson(client.id);
    await meetRequired(client.id, { token: person.token });
    const archived = await as('/client/archive', {
      operationId: randomUUID(),
      clientId: client.id,
    });
    expect(outcome(archived)).toEqual(OK);
    const before = await formsStored();
    expect(
      outcome(await webAnswer(client.id, PHONE, said('07 5550 0999'), { token: person.token })),
    ).toEqual({ status: 409, code: 'CLIENT_ARCHIVED' });
    expect(outcome(await webSubmit(client.id, { token: person.token }))).toEqual({
      status: 409,
      code: 'CLIENT_ARCHIVED',
    });
    expect(await formsStored()).toEqual(before);
    expect((await websiteOf(client.id, { token: person.token }))['archived']).toBe(true);
  });

  it('a resend of one operation saves once and submits once', async () => {
    const client = await freshClient('Website Resend');
    const person = await clientPerson(client.id);
    const operationId = randomUUID();
    for (const main of ['07 5550 0222', '07 5550 0222']) {
      // oxlint-disable-next-line no-await-in-loop -- the resend follows the first
      const sent = await webAnswer(client.id, PHONE, said(main), {
        token: person.token,
        operationId,
      });
      expect(outcome(sent)).toEqual(OK);
    }
    expect(await websiteCounts(client.id)).toEqual({ records: 1, links: 1 });
    await meetRequired(client.id, { token: person.token });
    const submitId = randomUUID();
    expect(
      outcome(await webSubmit(client.id, { token: person.token, operationId: submitId })),
    ).toEqual(OK);
    expect(
      outcome(await webSubmit(client.id, { token: person.token, operationId: submitId })),
    ).toEqual(OK);
    expect(await formSubmissions(client.id, WEBSITE)).toBe(1);
  });

  it('a form that is neither questionnaire, and an answer for the other form’s release, are refused naming what is wrong, and write nothing', async () => {
    const client = await freshClient('Website Wrong Form');
    const person = await clientPerson(client.id);
    const before = await formsStored();
    const unknown = await webAnswer(client.id, PHONE, said('0400'), {
      token: person.token,
      form: 'scaling_roadmap',
    });
    expect(outcome(unknown)).toEqual({ status: 422, code: 'FIELD_VALUE_INVALID' });
    expect(unknown.body['names']).toEqual(['form']);
    const crossed = await webAnswer(client.id, PHONE, said('0400'), {
      token: person.token,
      version: 'voice-2026-10-22-v5',
    });
    expect(outcome(crossed)).toEqual({ status: 422, code: 'VOICE_ANSWER_REFUSED' });
    // A brand voice question code is not a website question.
    const voiceCode = await webAnswer(client.id, LINE, said('Made-up'), { token: person.token });
    expect(outcome(voiceCode)).toEqual({ status: 422, code: 'VOICE_ANSWER_REFUSED' });
    expect(await formsStored()).toEqual(before);
  });
  it("a website submit's audit events: the refused one names the refusal, the applied one leads to its submission's form and version, and none holds an answer", async () => {
    const client = await freshClient('Website Audit');
    const person = await clientPerson(client.id);
    const canary = 'Made-up audit canary 0418';
    expect(
      outcome(await webAnswer(client.id, PHONE, said(canary), { token: person.token })),
    ).toEqual(OK);
    const short = randomUUID();
    expect(
      outcome(await webSubmit(client.id, { token: person.token, operationId: short })),
    ).toEqual({
      status: 409,
      code: 'VOICE_NOT_READY',
    });
    await meetRequired(client.id, { token: person.token });
    const met = randomUUID();
    expect(outcome(await webSubmit(client.id, { token: person.token, operationId: met }))).toEqual(
      OK,
    );

    const events = await harness.world.db.admin.execute<Record<string, unknown>>(
      `select a.operation_id, a.outcome, a.refusal_code, a.subject_record_id::text as subject,
              s.form, s.version, s.client_id::text as client
         from public.audit_events a
         left join public.questionnaire_submissions s
           on s.business_id = a.business_id and s.submitted_by_actor_id = a.actor_id
          and s.operation_id = a.operation_id
        where a.command = 'questionnaire.submit' and a.operation_id = any($1::text[])
        order by a.seq`,
      [[short, met]],
    );
    const record = (await websiteOf(client.id, { token: person.token }))['recordId'];
    expect(events).toEqual([
      expect.objectContaining({
        operation_id: short,
        outcome: 'refused',
        refusal_code: 'VOICE_NOT_READY',
        form: null,
      }),
      expect.objectContaining({
        operation_id: met,
        outcome: 'applied',
        subject: record,
        form: WEBSITE,
        version: WEBSITE_VERSION,
        client: client.id,
      }),
    ]);
    const held = await harness.world.db.admin.execute(
      `select a.* from public.audit_events a
        where a.command like 'questionnaire.%' and a.actor_id = (
          select submitted_by_actor_id from public.questionnaire_submissions where operation_id = $1)`,
      [met],
    );
    expect(held.length).toBeGreaterThan(2);
    expect(JSON.stringify(held)).not.toContain(canary);
  });
});
