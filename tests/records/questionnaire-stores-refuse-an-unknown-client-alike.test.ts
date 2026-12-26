// SPDX-License-Identifier: AGPL-3.0-only
//
// #3885: every questionnaire store answers a client that is not this business's with one refusal,
// word for word, so an answer never tells which store was asked or whether the id names something
// elsewhere. The client is looked for under its lock first, and nothing is asked or written after.
// Written against the eight separate copies and green on them. No database: no client is found.

import { describe, expect, it } from 'vitest';
import { saveVoiceAnswer } from '../../packages/core-records/src/voice/answers-store.ts';
import { importVoiceSections } from '../../packages/core-records/src/voice/import-sections-store.ts';
import { importVoiceSpace } from '../../packages/core-records/src/voice/import-store.ts';
import type { TenantQuery } from '../../packages/core-records/src/index.ts';
import { submitVoiceQuestionnaire } from '../../packages/core-records/src/voice/submissions-store.ts';
import { upgradeVoiceAnswers } from '../../packages/core-records/src/voice/upgrade-store.ts';
import { prepareWebsiteImport } from '../../packages/core-records/src/voice/website-import.ts';
import { saveWebsiteAnswer } from '../../packages/core-records/src/voice/website-store.ts';
import { submitWebsiteQuestionnaire } from '../../packages/core-records/src/voice/website-submissions.ts';
import { websiteSection } from './website-import-world.ts';

const clientId = 'client';
const by = { clientId, actorId: 'actor', operationId: 'operation' };
const answer = { ...by, version: '', questionCode: '', value: null };
const sections = { ...by, roadmap: undefined, consents: [], answeredFirst: new Set<string>() };
const space = { ...by, answers: {}, unmapped: [], submittedAt: null };

const STORES: readonly (readonly [string, (tx: TenantQuery) => Promise<unknown>])[] = [
  ['a brand voice answer', async (tx) => await saveVoiceAnswer(tx, answer)],
  ['a website answer', async (tx) => await saveWebsiteAnswer(tx, answer)],
  ['a brand voice submit', async (tx) => await submitVoiceQuestionnaire(tx, by)],
  ['a website submit', async (tx) => await submitWebsiteQuestionnaire(tx, by)],
  ['an upgrade', async (tx) => await upgradeVoiceAnswers(tx, { ...by, toVersion: 'made-up' })],
  ['a space copied', async (tx) => await importVoiceSpace(tx, { ...space, apply: true })],
  ['a space checked', async (tx) => await importVoiceSpace(tx, { ...space, apply: false })],
  ['sections copied', async (tx) => await importVoiceSections(tx, { ...sections, apply: true })],
  [
    'website answers copied',
    async (tx) => await prepareWebsiteImport(tx, clientId, websiteSection()),
  ],
];

describe('a client this business does not have', () => {
  it.each(STORES)('%s is refused in the same words, after one locked look', async (_name, run) => {
    const asked: string[] = [];
    const tx = {
      businessId: 'business',
      query: (sql: string) => {
        asked.push(sql);
        return Promise.resolve([]);
      },
    } as unknown as TenantQuery;
    expect(await run(tx)).toStrictEqual({
      ok: false,
      refusal: {
        refused: true,
        code: 'NOT_FOUND',
        names: ['clientId'],
        fixes: ['No client of this business has that id.'],
      },
    });
    expect(asked).toHaveLength(1);
    expect(asked[0]).toMatch(/from public\.clients c[\s\S]*for update of c/u);
  });
});
