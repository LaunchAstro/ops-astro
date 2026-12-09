// SPDX-License-Identifier: AGPL-3.0-only
//
// Two made-up releases of a small brand voice definition, for the upgrade proofs. The second
// keeps the name question as it was, recodes the contact question's options (its mapping says
// which earlier code is which), relabels one option of the words question, rewords the humour
// question, drops the area question and adds one. So an upgrade carries the name and the
// contact answer (its code translated) and leaves the words and humour questions unanswered.
// Every name, question and answer is made up.

import bank from '../../packages/core-records/src/voice/questionnaire-v5.json' with { type: 'json' };
import display from '../../packages/core-records/src/voice/questionnaire-v5-display.json' with { type: 'json' };
import {
  BRAND_VOICE_FORM,
  VOICE_V5,
  loadVoiceDefinition,
  questionnaireRelease,
  registerQuestionnaireRelease,
  type VoiceDefinition,
} from '../../packages/core-records/src/voice/index.ts';

export const FIRST_VERSION = 'madeup-2026-12-01-v1';
export const SECOND_VERSION = 'madeup-2026-12-02-v2';

/** Question codes: the name and words questions keep theirs; the contact question's changes. */
export const NAME = 'q_madeup_name';
export const REACH_FIRST = 'q_madeup_reach';
export const REACH_SECOND = 'q_madeup_reach_two';
export const WORDS = 'q_madeup_words';
export const HUMOUR_FIRST = 'q_madeup_humour';
export const HUMOUR_SECOND = 'q_madeup_humour_two';
export const AREA = 'q_madeup_area';
export const ADDED = 'q_madeup_added';

const question = (
  code: string,
  sourceId: string,
  prompt: string,
  type: string,
  options: readonly (readonly [string, string])[] = [],
): Record<string, unknown> => ({
  code,
  source_id: sourceId,
  section: 'Made-up section',
  group: 'made-up',
  prompt,
  type,
  ...(options.length === 0
    ? {}
    : { options: options.map(([optionCode, text]) => ({ code: optionCode, text })) }),
});

const define = (version: string, questions: readonly Record<string, unknown>[]): VoiceDefinition =>
  loadVoiceDefinition({ bank: { version, questions }, display: { version, overrides: {} } });

export const FIRST: VoiceDefinition = define(FIRST_VERSION, [
  question(NAME, 'madeup-1', 'What name do you trade under?', 'line'),
  question(REACH_FIRST, 'madeup-2', 'How do people reach you first?', 'pick', [
    ['opt_madeup_a1', 'Phone'],
    ['opt_madeup_a2', 'Email'],
    ['opt_madeup_a3', 'Something else'],
  ]),
  question(WORDS, 'madeup-3', 'Tick the words that sound like you.', 'tick', [
    ['opt_madeup_w1', 'Warm'],
    ['opt_madeup_w2', 'Plain'],
  ]),
  question(HUMOUR_FIRST, 'madeup-4', 'Is humour alright?', 'yn'),
  question(AREA, 'madeup-5', 'Where do you work?', 'short'),
]);

export const SECOND: VoiceDefinition = define(SECOND_VERSION, [
  question(NAME, 'madeup-1', 'What name do you trade under?', 'line'),
  question(REACH_SECOND, 'madeup-2', 'How do people reach you first?', 'pick', [
    ['opt_madeup_b1', 'Phone'],
    ['opt_madeup_b2', 'Email'],
    ['opt_madeup_b3', 'Something else'],
  ]),
  question(WORDS, 'madeup-3', 'Tick the words that sound like you.', 'tick', [
    ['opt_madeup_w1', 'Warm'],
    ['opt_madeup_w2', 'Plain-spoken'],
  ]),
  question(HUMOUR_SECOND, 'madeup-4', 'Is humour ever alright in your marketing?', 'yn'),
  question(ADDED, 'madeup-6', 'Which day suits a call?', 'short'),
]);

/** The second release's mapping: the contact question's earlier option codes, translated. */
export const SECOND_MAPPING: {
  readonly from: string;
  readonly options: Readonly<Record<string, Readonly<Record<string, string>>>>;
} = {
  from: FIRST_VERSION,
  options: {
    'madeup-2': {
      opt_madeup_a1: 'opt_madeup_b1',
      opt_madeup_a2: 'opt_madeup_b2',
      opt_madeup_a3: 'opt_madeup_b3',
    },
  },
};

/** An answer as the questionnaire sends it. */
export const said = (
  main: string | readonly string[],
  followup = '',
  note = '',
): {
  readonly main: string | readonly string[];
  readonly followup: string;
  readonly note: string;
} => ({
  main,
  followup,
  note,
});

/** A client's answers on the first release, one per question. */
export const FIRST_ANSWERS: Readonly<Record<string, ReturnType<typeof said>>> = {
  [NAME]: said('Made-up Joinery', '', 'Trading name'),
  [REACH_FIRST]: said('opt_madeup_a2', '', 'Mostly email'),
  [WORDS]: said(['opt_madeup_w1', 'opt_madeup_w2']),
  [HUMOUR_FIRST]: said('Yes'),
  [AREA]: said('Made-up Valley'),
};

/** The first made-up release, registered once and made current. */
export function releaseFirst(): void {
  if (questionnaireRelease(BRAND_VOICE_FORM, FIRST_VERSION) !== undefined) return;
  registerQuestionnaireRelease({ form: BRAND_VOICE_FORM, definition: FIRST, current: true });
}

/** The second made-up release, carried from the first, registered once and made current. */
export function releaseSecond(): void {
  releaseFirst();
  if (questionnaireRelease(BRAND_VOICE_FORM, SECOND_VERSION) !== undefined) return;
  registerQuestionnaireRelease({
    form: BRAND_VOICE_FORM,
    definition: SECOND,
    mapping: SECOND_MAPPING,
    current: true,
  });
}

/** v5's bank again under a made-up later version, mapped from v5: every answer carries. */
export const LATER_FIVE_VERSION = 'madeup-2026-12-09-v6';

/** The made-up later v5, registered once and never made current; answers its version. */
export function laterVoiceRelease(): string {
  if (questionnaireRelease(BRAND_VOICE_FORM, LATER_FIVE_VERSION) === undefined) {
    registerQuestionnaireRelease({
      form: BRAND_VOICE_FORM,
      definition: loadVoiceDefinition({
        bank: { ...bank, version: LATER_FIVE_VERSION },
        display: { ...display, version: LATER_FIVE_VERSION },
      }),
      mapping: { from: VOICE_V5.version, options: {} },
    });
  }
  return LATER_FIVE_VERSION;
}
