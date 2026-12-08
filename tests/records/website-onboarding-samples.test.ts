// SPDX-License-Identifier: AGPL-3.0-only
//
// Progress and readiness on the voice app's two fictional sample packages (voice-generator
// website-onboarding/sample/{health,trade}/website-answers.json at 0cef403, copied beside this file
// with their fictional 04xx phone numbers written 04xx-xxx-xxx so the client-material gate passes)
// match the voice app's own. The phone answers stay non-empty, so no count moves. The expected numbers were computed by the voice app's own rules, not
// this module: src/questionnaire.ts at 0cef403e2d448a08a369d94f7f50aa1dd387d3fb, loaded through vite
// as its scripts/check-website-form.mjs loads it, fed by ./website-onboarding-samples/answers.ts:
//   per section: websiteProgress(questions in the section, questions, answers)
//   overall:     websiteProgress(questions, questions, answers)
//   readiness:   submissionReadiness(questions, answers)

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  WEBSITE_V1,
  websiteProgress,
  websiteReadiness,
} from '../../packages/core-records/src/voice/index.ts';
import { sampleAnswers } from './website-onboarding-samples/answers.ts';

const HERE = import.meta.dirname;
const bank = JSON.parse(
  readFileSync(
    join(HERE, '../../packages/core-records/src/voice/website-onboarding-v1.json'),
    'utf8',
  ),
) as Parameters<typeof sampleAnswers>[0];
const load = (name: string) =>
  sampleAnswers(
    bank,
    JSON.parse(readFileSync(join(HERE, 'website-onboarding-samples', `${name}.json`), 'utf8')),
  );
const SECTIONS = [
  'Start here',
  'Your details',
  'Pages and services',
  'How your website should sound',
  'Look and feel',
  'Your team',
  'Proof',
  'Being found',
  'Accounts and access',
  'Your files',
  'Sign-off',
];
const sections = (pairs: readonly (readonly [number, number])[]) =>
  pairs.map(([answered, total], index) => ({ section: SECTIONS[index], answered, total }));

describe('the health sample (Wattle Hollow Physiotherapy) scores as the voice app scores it', () => {
  const answers = load('health');

  it('counts only what the client is shown: 47 of 69, Proof empty for a health business', () => {
    expect(websiteProgress(WEBSITE_V1, answers)).toEqual({
      sections: sections([
        [3, 3],
        [11, 13],
        [4, 6],
        [5, 8],
        [4, 11],
        [4, 4],
        [0, 0],
        [3, 4],
        [11, 15],
        [1, 2],
        [1, 3],
      ]),
      answered: 47,
      total: 69,
    });
  });

  it('is not ready: 20 of 21 required, the photos link (a WeTransfer link) missing', () => {
    expect(websiteReadiness(WEBSITE_V1, answers)).toEqual({
      answered: 20,
      total: 21,
      required: 21,
      remaining: 1,
      ready: false,
      missingLinks: ['q_f7eb83a31d33'],
    });
  });
});

describe('the trade sample (Tallowood Bay Roofing) scores as the voice app scores it', () => {
  const answers = load('trade');

  it('counts 79 of the 80 shown', () => {
    expect(websiteProgress(WEBSITE_V1, answers)).toEqual({
      sections: sections([
        [5, 5],
        [15, 15],
        [6, 6],
        [8, 8],
        [11, 11],
        [4, 4],
        [3, 3],
        [4, 4],
        [19, 19],
        [2, 2],
        [2, 3],
      ]),
      answered: 79,
      total: 80,
    });
  });

  it('is ready: every one of the 25 required questions met, no link missing', () => {
    expect(websiteReadiness(WEBSITE_V1, answers)).toEqual({
      answered: 25,
      total: 25,
      required: 25,
      remaining: 0,
      ready: true,
      missingLinks: [],
    });
  });
});
