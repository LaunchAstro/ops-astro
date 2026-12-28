// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: Website import preserves distinct draft and submitted snapshots, source bytes and client answers; dry runs and repeat copies write no product rows; receipts count copies; malformed data writes nothing.
/* eslint-disable max-lines-per-function -- one suite shares the client world */

import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { serverUrl } from '../acceptance/world.ts';
import { as, outcome, useClientsWorld } from '../authority/c32-clients-world.ts';
import { freshClient } from './client-record-world.ts';
import { clientPerson, said } from './brand-voice-world.ts';
import { submissionsOf } from './brand-voice-submit-world.ts';
import { meetRequired, webSubmit } from './website-onboarding-world.ts';
import {
  digestOf,
  exportFile,
  importFile,
  importSpace,
  importStored,
  removeExports,
  space,
} from './brand-voice-import-world.ts';
import {
  COPIED_AT,
  PHONE,
  WEBSITE,
  questionnaireOf,
  websiteCounts,
  websiteGet,
  websiteSection,
  websiteSpace,
} from './website-import-world.ts';

useClientsWorld();
afterEach(removeExports);
const OK = { status: 200, code: 'ok' };
const counts = (receipt: unknown) => (receipt as { sections: { totals: unknown } }).sections.totals;

describe.skipIf(serverUrl === undefined)('website answers copied from a voice export', () => {
  it('two clients read back distinct draft and submission answers and the receipt counts both', async () => {
    const one = await freshClient('Website Copy One');
    const two = await freshClient('Website Copy Two');
    const spaces = [websiteSpace(one.id, 'One'), websiteSpace(two.id, 'Two')];
    const file = exportFile(spaces);
    const digest = digestOf(file);
    const copied = await importFile(file, true);
    expect(copied.exit).toBe(0);
    expect(digestOf(file)).toBe(digest);
    expect(copied.receipt).toMatchObject({
      sections: { skipped: [], totals: { websiteAnswers: 2, websiteSubmissions: 2 } },
    });
    for (const each of spaces) {
      // oxlint-disable-next-line no-await-in-loop -- read each client's separate record
      const read = await websiteGet(each.clientId);
      expect(outcome(read)).toEqual(OK);
      const form = questionnaireOf(read);
      expect(form['version']).toBe(each.website.version);
      expect(form['answers']).toEqual(each.website.answers);
      expect(form['submissions']).toEqual([
        expect.objectContaining({
          answers: each.website.submission.answers,
          copiedFrom: 'voice_app',
          copiedAt: expect.any(String),
        }),
      ]);
      const submissions = form['submissions'] as Record<string, unknown>[];
      expect(submissions[0]?.['submittedAt']).toBe(COPIED_AT);
    }
  });

  it('a dry run leaves every product row and the export unchanged and counts the same as apply', async () => {
    const client = await freshClient('Website Dry');
    const file = exportFile([websiteSpace(client.id)]);
    const digest = digestOf(file);
    const before = await importStored();
    const dry = await importFile(file, false);
    expect(dry.exit).toBe(0);
    expect(await importStored()).toEqual(before);
    expect(digestOf(file)).toBe(digest);
    expect(await websiteCounts(client.id)).toEqual({ records: 0, submissions: 0 });
    const applied = await importFile(file, true);
    expect(applied.exit).toBe(0);
    expect(counts(dry.receipt)).toEqual(counts(applied.receipt));
    expect(counts(applied.receipt)).toMatchObject({ websiteAnswers: 1, websiteSubmissions: 1 });
  });

  it('another apply copies nothing and names the earlier website copy', async () => {
    const client = await freshClient('Website Again');
    const file = exportFile([websiteSpace(client.id)]);
    expect((await importFile(file, true)).exit).toBe(0);
    const before = await importStored();
    const again = await importFile(file, true);
    expect(again.exit).toBe(0);
    expect(again.receipt).toMatchObject({
      sections: {
        copied: [{ website: { answers: 0, submission: false, reason: 'already_copied' } }],
        totals: { websiteAnswers: 0, websiteSubmissions: 0 },
      },
    });
    expect(await importStored()).toEqual(before);
    expect(await websiteCounts(client.id)).toEqual({ records: 1, submissions: 1 });
  });

  it('existing client answers are kept and the receipt explains why the website was skipped', async () => {
    const client = await freshClient('Website Already Answered');
    const person = await clientPerson(client.id);
    const website = websiteSection();
    expect(
      outcome(
        await as(
          '/questionnaire/answer',
          {
            operationId: randomUUID(),
            clientId: client.id,
            form: WEBSITE,
            version: website.version,
            questionCode: PHONE,
            value: said('Made-up client phone'),
          },
          person.token,
        ),
      ),
    ).toEqual(OK);
    const copy = await importSpace(
      { clientId: client.id, spaceCode: 'website', website },
      { apply: true },
    );
    expect(outcome(copy)).toEqual(OK);
    expect(copy.body['detail']).toMatchObject({
      website: { answers: 0, submission: false, reason: 'already_answered' },
    });
    expect(questionnaireOf(await websiteGet(client.id))['answers']).toEqual({
      [PHONE]: said('Made-up client phone'),
    });
    expect(await websiteCounts(client.id)).toEqual({ records: 1, submissions: 0 });
  });

  it('a draft without a submission copies and a submission can preserve answers absent from the draft', async () => {
    for (const emptyDraft of [false, true]) {
      // oxlint-disable-next-line no-await-in-loop -- separate clients for the two source states
      const client = await freshClient('Website Source State');
      const website = {
        ...websiteSection(),
        ...(emptyDraft ? { answers: {} } : { submission: null }),
      };
      // oxlint-disable-next-line no-await-in-loop -- copy this client's source state
      const copy = await importSpace(
        { clientId: client.id, spaceCode: 'state', website },
        { apply: true },
      );
      expect(outcome(copy)).toEqual(OK);
      // oxlint-disable-next-line no-await-in-loop -- read through the product API
      const read = questionnaireOf(await websiteGet(client.id));
      expect(read['answers']).toEqual(website.answers);
      expect(read['submissions']).toHaveLength(emptyDraft ? 1 : 0);
      // oxlint-disable-next-line no-await-in-loop -- both source states must remain identifiable on replay
      const again = await importSpace(
        { clientId: client.id, spaceCode: 'state', website },
        { apply: true },
      );
      expect(again.body['detail']).toMatchObject({
        website: { reason: 'already_copied', answers: 0, submission: false },
      });
    }
  });

  it('a historical snapshot can be incomplete, stays on the website form and survives a later client submission', async () => {
    const client = await freshClient('Website Later Submission');
    const website = websiteSection();
    expect(
      outcome(
        await importSpace(
          { clientId: client.id, spaceCode: 'historical', website },
          { apply: true },
        ),
      ),
    ).toEqual(OK);
    expect(
      outcome(await importSpace(space(client.id, 'Separate brand voice'), { apply: true })),
    ).toEqual(OK);
    const person = await clientPerson(client.id);
    expect(outcome(await webSubmit(client.id, { token: person.token }))).toEqual({
      status: 409,
      code: 'VOICE_NOT_READY',
    });
    await meetRequired(client.id, { token: person.token });
    expect(outcome(await webSubmit(client.id, { token: person.token }))).toEqual(OK);
    const read = questionnaireOf(await websiteGet(client.id));
    const submissions = read['submissions'] as Record<string, unknown>[];
    expect(submissions).toHaveLength(2);
    expect(submissions.filter((row) => row['copiedFrom'] === 'voice_app')).toEqual([
      expect.objectContaining({ answers: website.submission.answers }),
    ]);
    const brand = await submissionsOf(client.id, person.token, 'alpha', true);
    expect(brand).toHaveLength(1);
    expect(brand[0]?.['version']).toMatch(/^voice-/u);
    expect(submissions.every((row) => String(row['version']).startsWith('website-'))).toBe(true);
  });

  it.each([
    ['unknown question', { answers: { unrecognised: said('Made-up') } }],
    ['bad answer', { answers: { [PHONE]: said(['wrong', 'shape']) } }],
    ['unknown version', { version: 'website-2099-01-01-v9' }],
    ['future submission', { submission: { submittedAt: '2999-01-01T00:00:00Z', answers: {} } }],
    [
      'bad snapshot',
      { submission: { submittedAt: COPIED_AT, answers: { [PHONE]: said(['wrong']) } } },
    ],
    ['unknown field', { extra: 'Made-up' }],
    ['no answers', { answers: {}, submission: null }],
  ])('%s refuses before any product row changes', async (_name, change) => {
    const client = await freshClient('Website Invalid');
    const before = await importStored();
    const copy = await importSpace(
      {
        clientId: client.id,
        spaceCode: 'invalid',
        website: { ...websiteSection(), ...change },
      },
      { apply: true },
    );
    expect(copy.status).toBe(422);
    expect(await importStored()).toEqual(before);
  });
});
