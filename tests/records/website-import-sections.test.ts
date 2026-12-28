// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: Website sections share atomic validation with roadmap answers, preserve CLI continuation and mixed-call refusals, and copy answer maps independently of key order.
/* eslint-disable max-lines-per-function -- one suite shares the client world */

import { afterEach, describe, expect, it } from 'vitest';
import { VOICE_V5, WEBSITE_V1 } from '../../packages/core-records/src/voice/index.ts';
import { serverUrl } from '../acceptance/world.ts';
import { outcome, useClientsWorld } from '../authority/c32-clients-world.ts';
import { freshClient } from './client-record-world.ts';
import { answersOf, said } from './brand-voice-world.ts';
import {
  exportFile,
  importFile,
  importSpace,
  importStored,
  removeExports,
} from './brand-voice-import-world.ts';
import {
  PHONE,
  questionnaireOf,
  websiteGet,
  websiteSection,
  websiteSpace,
} from './website-import-world.ts';

useClientsWorld();
afterEach(removeExports);
const OK = { status: 200, code: 'ok' };
const ROADMAP = VOICE_V5.questions.find((question) => question.section === 'Scaling Roadmap');
const roadmap = {
  version: 'roadmap-2026-10-13-v1',
  answers: { [ROADMAP?.sourceId ?? '']: said('Yes') },
};

describe.skipIf(serverUrl === undefined)('website answers beside the other copied sections', () => {
  it('an invalid website snapshot prevents a valid roadmap in the same call from writing', async () => {
    const client = await freshClient('Website Atomic Sections');
    const before = await importStored();
    const invalid = await importSpace(
      {
        clientId: client.id,
        spaceCode: 'atomic',
        roadmap,
        website: {
          ...websiteSection(),
          submission: { submittedAt: '2999-01-01T00:00:00Z', answers: {} },
        },
      },
      { apply: true },
    );
    expect(invalid.status).toBe(422);
    expect(await importStored()).toEqual(before);
  });

  it('a website copied earlier does not stop fresh roadmap answers in the same call', async () => {
    const client = await freshClient('Website Other Sections');
    const body = { clientId: client.id, spaceCode: 'other', website: websiteSection() };
    expect(outcome(await importSpace(body, { apply: true }))).toEqual(OK);
    const again = await importSpace({ ...body, roadmap }, { apply: true });
    expect(outcome(again)).toEqual(OK);
    expect(again.body['detail']).toMatchObject({
      roadmap: { copied: 1 },
      website: { answers: 0, reason: 'already_copied' },
    });
    expect((await answersOf(client.id))['answers']).toEqual({ [ROADMAP?.code ?? '']: said('Yes') });
  });

  it('refused brand voice answers keep website answers waiting with a named reason', async () => {
    const client = await freshClient('Website Brand Refusal');
    const file = exportFile([
      { ...websiteSpace(client.id), answers: { unknown: said('Made-up') } },
    ]);
    const copied = await importFile(file, true);
    expect(copied.exit).toBe(1);
    expect(copied.receipt).toMatchObject({
      sections: { skipped: [{ clientId: client.id, code: 'BRAND_VOICE_NOT_COPIED' }], copied: [] },
    });
    expect(questionnaireOf(await websiteGet(client.id))['answers']).toEqual({});
  });

  it('brand voice fields and a website section cannot be combined in one command', async () => {
    const client = await freshClient('Website Mixed Command');
    const before = await importStored();
    const refused = await importSpace(websiteSpace(client.id), { apply: true });
    expect(outcome(refused)).toEqual({ status: 422, code: 'FIELD_VALUE_INVALID' });
    expect(await importStored()).toEqual(before);
  });

  it('answer map key order does not change the copied draft or submitted snapshot', async () => {
    const client = await freshClient('Website Key Order');
    const email =
      WEBSITE_V1.questions.find((question) => question.sourceId === 'w-facts-public-email')?.code ??
      '';
    const answers = { [email]: said('Made-up public contact'), [PHONE]: said('Made-up phone') };
    const website = {
      ...websiteSection(),
      answers,
      submission: {
        ...websiteSection().submission,
        answers: Object.fromEntries(Object.entries(answers).toReversed()),
      },
    };
    const copied = await importSpace(
      { clientId: client.id, spaceCode: 'order', website },
      { apply: true },
    );
    expect(outcome(copied)).toEqual(OK);
    const form = questionnaireOf(await websiteGet(client.id));
    expect(form['answers']).toEqual(answers);
    expect(form['submissions']).toEqual([expect.objectContaining({ answers })]);
  });
});
