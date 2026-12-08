// SPDX-License-Identifier: AGPL-3.0-only
//
// The website form's prefill map: every entry names a real website question, brand voice v5
// question or account field, and every part, map and column it reads exists, as the voice app's
// src/prefill.ts reads them at 0cef403. A map that names something missing is refused at load.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  VOICE_V5,
  WEBSITE_V1,
  loadWebsiteDefinition,
} from '../../packages/core-records/src/voice/index.ts';

const DIR = join(import.meta.dirname, '../../packages/core-records/src/voice');
const rawBank = JSON.parse(readFileSync(join(DIR, 'website-onboarding-v1.json'), 'utf8')) as {
  prefill: Record<string, unknown>[];
  [key: string]: unknown;
};
const by = (sourceId: string) => {
  const question = WEBSITE_V1.questions.find((q) => q.sourceId === sourceId);
  if (question === undefined) throw new Error(sourceId);
  return question;
};
// One entry changed in a fresh copy of the bank: its source part, its map or its column.
const entry = (to: string, toPart?: string) => {
  const index = rawBank.prefill.findIndex(
    (item) => item['to'] === to && (toPart === undefined || item['to_part'] === toPart),
  );
  if (index < 0) throw new Error(`no prefill entry for ${to}`);
  return index;
};
const withEntry = (
  index: number,
  change: (item: Record<string, unknown>) => Record<string, unknown>,
) => ({
  ...rawBank,
  prefill: rawBank.prefill.map((item, at) => (at === index ? change(item) : item)),
});
const withSource = (index: number, source: Record<string, unknown>) =>
  withEntry(index, (item) => ({
    ...item,
    from: [{ ...(item['from'] as Record<string, unknown>[])[0], ...source }],
  }));
const abn = entry('w-facts-abn');
const contact = entry('w-access-registrant', 'Contact name');
const email = entry('w-access-registrant', 'Email');
const locations = entry('w-facts-locations');
const socials = entry('w-facts-socials');

describe('the prefill map', () => {
  it('offers brand voice, account and earlier website answers into twelve website questions', () => {
    expect(WEBSITE_V1.prefill).toHaveLength(12);
    expect(WEBSITE_V1.prefill[0]).toEqual({
      to: 'w-facts-abn',
      toPart: null,
      mode: 'copy',
      transform: 'abn-digits',
      from: [{ instrument: 'voice', sourceId: 'profile-abn-v3', part: 'followup' }],
      map: null,
      column: null,
    });
    const voiceSources = new Set(VOICE_V5.questions.map((q) => q.sourceId));
    for (const offered of WEBSITE_V1.prefill) {
      expect(by(offered.to).sourceId).toBe(offered.to);
      for (const source of offered.from.filter((item) => item.instrument === 'voice'))
        expect(voiceSources.has(source.sourceId), source.sourceId).toBe(true);
    }
  });

  it.each([
    ['a target that is not a website question', { to: 'w-nowhere' }],
    [
      'a brand voice source not in v5',
      { from: [{ instrument: 'voice', source_id: 'voice-nope' }] },
    ],
    ['a target column the question lacks', { to: 'w-signoff-people', to_part: 'Shoe size' }],
    ['an unknown transform', { transform: 'guess' }],
    ['an unknown mode', { mode: 'overwrite' }],
    ['an unknown instrument', { from: [{ instrument: 'roadmap', source_id: 'x' }] }],
    ['no source', { from: [] }],
  ])('refuses %s', (_name, change) => {
    const prefill = [{ ...rawBank.prefill[0], ...change }];
    expect(() => loadWebsiteDefinition({ ...rawBank, prefill })).toThrow(/website definition/u);
  });
});

describe('the prefill map refuses a source part that does not exist', () => {
  it.each([
    ['a field part that is not a row of its source', withSource(contact, { part: 'Shoe size' })],
    ['a brand voice part that is neither main nor followup', withSource(abn, { part: 'folowup' })],
    ['a part on the account email', withSource(email, { part: 'followup' })],
  ])('refuses %s', (_name, content) => {
    expect(() => loadWebsiteDefinition(content)).toThrow(/website definition/u);
  });
});

describe('the prefill map refuses a map or column that does not exist', () => {
  it.each([
    [
      'an address map onto a field the target lacks',
      withEntry(locations, (item) => ({
        ...item,
        map: { ...(item['map'] as Record<string, string>), street: 'Shoe size' },
      })),
    ],
    [
      'an address map from a part the address split does not give',
      withEntry(locations, (item) => ({
        ...item,
        map: { ...(item['map'] as Record<string, string>), suburb: 'Street address' },
      })),
    ],
    [
      'a ticks-to-rows map from an option its source does not have',
      withEntry(socials, (item) => ({
        ...item,
        map: { ...(item['map'] as Record<string, string>), Myspace: 'Myspace' },
      })),
    ],
    [
      'a ticks-to-rows entry with no column',
      withEntry(socials, (item) =>
        Object.fromEntries(Object.entries(item).filter(([key]) => key !== 'column')),
      ),
    ],
    [
      'a map on a transform that reads none',
      withEntry(abn, (item) => ({ ...item, map: { a: 'b' } })),
    ],
  ])('refuses %s', (_name, content) => {
    expect(() => loadWebsiteDefinition(content)).toThrow(/website definition/u);
  });

  it('the copied map loads with every part, map and column it names', () => {
    const fields = WEBSITE_V1.prefill.map((item) => [item.to, item.toPart, item.column]);
    expect(fields).toContainEqual(['w-facts-socials', null, 'Network']);
    expect(WEBSITE_V1.prefill[contact]?.from[0]).toEqual({
      instrument: 'website',
      sourceId: 'w-signoff-people',
      part: 'Name',
    });
  });
});

describe('a ticks-to-rows map names a website tick option by its key', () => {
  it('a ticks-to-rows map from a website tick names its options by key, as the voice app reads them', () => {
    const days = (map: Record<string, string>) =>
      withEntry(socials, (item) => ({
        ...item,
        from: [{ instrument: 'website', source_id: 'w-facts-days' }],
        map,
      }));
    expect(() => loadWebsiteDefinition(days({ Monday: 'Monday' }))).toThrow(/website definition/u);
    expect(() => loadWebsiteDefinition(days({ mon: 'Monday' }))).not.toThrow();
  });
});
