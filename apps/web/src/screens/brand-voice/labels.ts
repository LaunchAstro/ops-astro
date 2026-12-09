// SPDX-License-Identifier: AGPL-3.0-only
//
// The words the questionnaire screen puts around the v5 bank: each section's title and note as
// the voice app shows them, how long a section takes, and the collection statement. The bank
// gives no minutes, so they are the voice app's own estimate per question kind
// (`src/questionnaire-labels.ts` there): a person answering one card with nothing filled in.

import type { VoiceQuestion } from '../../../../../packages/core-records/src/voice/definition.ts';

/** The one section the voice app shows under another title. */
export const sectionTitle = (section: string): string =>
  section === 'Paste and tell us' ? 'Examples and stories' : section;

const NOTES: Readonly<Record<string, string>> = {
  'Your story and your shoot': 'Your story, and what we photograph first',
  'Your customers': 'Who you serve and what they ask',
  'How you sound': 'Your tone, words and personality',
  'What you sell and what we may say': 'Your offers, proof and the rules we follow',
  'Scaling Roadmap': 'Where your marketing stands today',
  'Paste and tell us': 'Examples and stories that shape your voice',
};

export const sectionNote = (section: string): string =>
  NOTES[section] ?? 'More detail to shape your voice';

/** Seconds to answer one card of each kind; a richer control counts as a written answer. */
const CARD_SECONDS: Readonly<Record<VoiceQuestion['kind'], number>> = {
  yn: 10,
  likert: 10,
  pick: 15,
  tick: 20,
  line: 40,
  short: 75,
};

/** About how many minutes the questions shown take, rounded up. */
export const sectionMinutes = (questions: readonly VoiceQuestion[]): number =>
  Math.ceil(
    questions.reduce(
      (total, question) =>
        total + (question.control.kind === 'default' ? CARD_SECONDS[question.kind] : 40),
      0,
    ) / 60,
  );

/** Decision 25.3 of the forms roadmap: a statement the person can read, and no consent box. */
export const COLLECTION_STATEMENT =
  'Agency Astro collects your answers to write your brand voice and plan your shoot. They are ' +
  "kept with your business's record in Ops Astro, where our team reads them. Every question is " +
  'optional, and you can change an answer at any time, after you submit too. How we handle ' +
  'your information: agencyastro.com/privacy.';

/** The day a submission was made, in words. */
export const submittedOn = (at: string): string =>
  new Date(at).toLocaleDateString('en-AU', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'Australia/Brisbane',
  });
