// SPDX-License-Identifier: AGPL-3.0-only
//
// The website form's own rules beside the brand voice ones: only the main answer answers a
// question; progress counts what the client is shown, fallbacks never on their own; readiness is
// every shown required question met; the prefill map names real brand voice and website
// questions. The module is pure, and loading it leaves the brand voice definition and its 80
// percent readiness as they were.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  VOICE_V5,
  WEBSITE_V1,
  answerOf,
  loadWebsiteDefinition,
  voiceReadiness,
  websiteAnswered,
  websiteProgress,
  websiteQuestionShows,
  websiteReadiness,
  type VoiceAnswers,
} from '../../packages/core-records/src/voice/index.ts';

const DIR = join(import.meta.dirname, '../../packages/core-records/src/voice');
const rawBank = JSON.parse(readFileSync(join(DIR, 'website-onboarding-v1.json'), 'utf8')) as {
  questions: Record<string, unknown>[];
  prefill: Record<string, unknown>[];
  sections: Record<string, unknown>[];
  [key: string]: unknown;
};
const by = (sourceId: string) => {
  const question = WEBSITE_V1.questions.find((q) => q.sourceId === sourceId);
  if (question === undefined) throw new Error(sourceId);
  return question;
};
const answer = (main: string | string[]) => ({ main, followup: '', note: '' });
const drive = 'https://drive.google.com/drive/folders/x';

type Answer = { main: string | string[]; followup: string; note: string };
const leastFor = (q: (typeof WEBSITE_V1.questions)[number]): Answer => {
  const first = q.options[0]?.code ?? 'x';
  if (q.linkHosts.length > 0) return answer(drive);
  if (q.kind === 'tick') return answer([first]);
  if (q.kind === 'pick') return answer(first);
  return answer(q.kind === 'yn' ? 'Yes' : 'Written');
};
// The given answers, then every required question they leave shown and unanswered met with the
// least the form takes (a pick's first option, Yes, text, a valid link), until none is left.
function meetRequired(given: Record<string, Answer> = {}): Record<string, Answer> {
  const answers = { ...given };
  for (let pass = 0; pass < 10; pass += 1) {
    const open = WEBSITE_V1.questions.filter(
      (q) =>
        q.required &&
        q.fallbackFor === null &&
        !(q.code in answers) &&
        websiteQuestionShows(WEBSITE_V1, answers, q.code),
    );
    if (open.length === 0) return answers;
    for (const q of open) answers[q.code] = leastFor(q);
  }
  throw new Error('required questions kept opening');
}
const imagery = by('w-look-imagery');
const optionNamed = (q: (typeof WEBSITE_V1.questions)[number], start: string): string => {
  const found = q.options.find((o) => o.text.startsWith(start))?.code;
  if (found === undefined) throw new Error(`${q.sourceId} has no option ${start}`);
  return found;
};
// Stock photos need no photos link, so this base leaves the photos link hidden.
const stock = (): Record<string, Answer> =>
  meetRequired({ [imagery.code]: answer(optionNamed(imagery, 'Licensed stock')) });

describe('only the main answer answers a website question', () => {
  it('a note or a follow-up alone answers nothing; blank list entries answer nothing', () => {
    expect(websiteAnswered(answerOf({}, by('w-facts-phone').code))).toBe(false);
    expect(websiteAnswered({ main: '', followup: '07 5550 1111', note: '' })).toBe(false);
    expect(websiteAnswered({ main: '', followup: '', note: 'ring the office' })).toBe(false);
    expect(websiteAnswered({ main: ['', ' '], followup: '', note: 'x' })).toBe(false);
    expect(websiteAnswered(answer('07 5550 1111'))).toBe(true);
    expect(websiteAnswered(answer(['', 'a']))).toBe(true);
  });

  it('a required phone with only a note leaves the form one short', () => {
    const phone = by('w-facts-phone');
    expect(phone).toMatchObject({ required: true, visibleWhen: null });
    const answers = { ...stock(), [phone.code]: { main: '', followup: '', note: 'call' } };
    expect(websiteReadiness(WEBSITE_V1, answers)).toMatchObject({ remaining: 1, ready: false });
  });
});

describe('readiness: every shown required question met', () => {
  it('nothing answered: not ready, the unconditional required questions due', () => {
    const due = WEBSITE_V1.questions.filter((q) => q.required && q.visibleWhen === null);
    expect(websiteReadiness(WEBSITE_V1, {})).toEqual({
      answered: 0,
      total: due.length,
      required: due.length,
      remaining: due.length,
      ready: false,
      missingLinks: [by('w-link-logo').code],
    });
  });

  it('every unconditional one met is ready; a conditional one becomes due only when shown', () => {
    expect(websiteReadiness(WEBSITE_V1, stock())).toMatchObject({ ready: true });
    const shown = { ...stock(), [imagery.code]: answer(optionNamed(imagery, 'Our own photos')) };
    expect(websiteReadiness(WEBSITE_V1, shown)).toMatchObject({
      ready: false,
      remaining: 1,
      missingLinks: [by('w-photos-link').code],
    });
    const linked = { ...shown, [by('w-photos-link').code]: answer(drive) };
    expect(websiteReadiness(WEBSITE_V1, linked)).toMatchObject({ ready: true, remaining: 0 });
  });
});

describe('readiness with fallbacks and hidden questions', () => {
  it('a fallback answer meets the logo; the fallback is never due or counted itself', () => {
    const logo = by('w-link-logo');
    const logoNone = by('w-file-logo-none');
    const answers = {
      ...stock(),
      [logo.code]: answer(''),
      [logoNone.code]: answer(logoNone.options[0]?.code ?? ''),
    };
    const ready = websiteReadiness(WEBSITE_V1, answers);
    expect(ready).toMatchObject({ ready: true, missingLinks: [] });
    expect(ready.total).toBe(websiteReadiness(WEBSITE_V1, stock()).total);
    const counted = websiteProgress(WEBSITE_V1, answers).sections.find(
      (s) => s.section === logoNone.section,
    );
    expect(counted?.total).toBe(
      WEBSITE_V1.questions.filter(
        (q) => q.section === logoNone.section && q.fallbackFor === null && q.visibleWhen === null,
      ).length,
    );
  });

  it('a hidden required question is never due, and its kept answer is not deleted', () => {
    const photos = by('w-photos-link');
    const answers: VoiceAnswers = { ...stock(), [photos.code]: answer('not a link') };
    expect(websiteReadiness(WEBSITE_V1, answers).ready).toBe(true);
    expect(answers[photos.code]?.main).toBe('not a link');
  });
});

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
    for (const entry of WEBSITE_V1.prefill) {
      expect(by(entry.to).sourceId).toBe(entry.to);
      for (const source of entry.from.filter((item) => item.instrument === 'voice'))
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

describe('the definition refuses a bank whose website marks are wrong', () => {
  const edit = (sourceId: string, change: Record<string, unknown>) => ({
    ...rawBank,
    questions: rawBank.questions.map((q) =>
      q['source_id'] === sourceId ? { ...q, ...change } : q,
    ),
  });

  it.each([
    [
      'a fallback for a question with no link',
      edit('w-file-logo-none', { fallback_for: 'w-start-goal' }),
    ],
    ['a required mark that is not true or false', edit('w-start-goal', { required: 'yes' })],
    ['an empty host list', edit('w-link-logo', { link_hosts: [] })],
    [
      'a long field that is not a row field',
      edit('w-team-members', { long_fields: ['Shoe size'] }),
    ],
    ['a brand voice version other than v5', { ...rawBank, voice_version: 'voice-old' }],
    [
      'section titles out of step with the questions',
      { ...rawBank, sections: rawBank.sections.slice(1) },
    ],
  ])('refuses %s', (_name, content) => {
    expect(() => loadWebsiteDefinition(content)).toThrow(/website definition/u);
  });

  it('the bank as copied loads, frozen', () => {
    expect(() => loadWebsiteDefinition(rawBank)).not.toThrow();
    expect(Object.isFrozen(WEBSITE_V1)).toBe(true);
    expect(Object.isFrozen(WEBSITE_V1.questions[0]?.linkHosts)).toBe(true);
    expect(Object.isFrozen(WEBSITE_V1.prefill[0]?.from)).toBe(true);
  });
});

describe('pure, and the brand voice rules unchanged beside it', () => {
  it('the website files import only their own folder and read no clock, network or environment', () => {
    for (const name of ['website-definition.ts', 'website-rules.ts']) {
      const text = readFileSync(join(DIR, name), 'utf8');
      for (const [, target] of text.matchAll(/\bfrom\s+'([^']+)'/gu))
        expect(target, `${name} imports ${target}`).toMatch(/^\.\/[\w.-]+\.(?:ts|json)$/u);
      const code = text.replaceAll(/\/\/.*$/gmu, '');
      expect(code, name).not.toMatch(
        /\b(?:Date|performance|Math\.random|crypto|fetch|XMLHttpRequest|WebSocket|process|globalThis|setTimeout|setInterval|import\s*\(|require\s*\()/u,
      );
    }
  });

  it('brand voice v5 still counts every question at 80 percent, the website form only what shows', () => {
    expect(VOICE_V5.questions).toHaveLength(146);
    expect(voiceReadiness(VOICE_V5, {})).toEqual({
      answered: 0,
      total: 146,
      required: 117,
      remaining: 117,
      ready: false,
    });
    expect(websiteProgress(WEBSITE_V1, {}).total).toBeLessThan(WEBSITE_V1.questions.length);
  });
});
