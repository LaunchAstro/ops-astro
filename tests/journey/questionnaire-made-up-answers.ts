// SPDX-License-Identifier: AGPL-3.0-only
//
// The answers the practice run's made-up client gives (`questionnaire-practice-run.ts`), worked
// out from the released forms themselves: one valid answer to every question the form shows,
// choosing what opens a follow-on question where there is one. The run types them in a browser
// and compares what the server kept with this list, so a lost word names its question.

import type {
  VoiceDefinition,
  VoiceQuestion,
} from '../../packages/core-records/src/voice/definition.ts';
import {
  choicesFor,
  questionShows,
  standAloneOptions,
  type VoiceAnswer,
  type VoiceAnswers,
} from '../../packages/core-records/src/voice/rules.ts';
import {
  WEBSITE_V1,
  type WebsiteDefinition,
} from '../../packages/core-records/src/voice/website-definition.ts';
import { websiteQuestionShows } from '../../packages/core-records/src/voice/website-rules.ts';

/** One question of a form, in the order the client meets it. */
export interface Planned {
  /** The section's place in the form. */
  readonly section: number;
  readonly question: VoiceQuestion;
  readonly answer: VoiceAnswer;
}

export const wordsFor = (code: string): string => `Made-up words for ${code}`;

/** The values of `asked` that open another question, as that question's rule names them. */
const opening = (definition: VoiceDefinition, asked: VoiceQuestion): readonly string[] =>
  definition.questions.flatMap((each) =>
    each.visibleWhen?.sourceId === asked.sourceId ? [each.visibleWhen.main].flat() : [],
  );

function mainFor(
  definition: VoiceDefinition,
  answers: VoiceAnswers,
  asked: VoiceQuestion,
): VoiceAnswer['main'] {
  const { control } = asked;
  const hosts = 'linkHosts' in asked ? (asked.linkHosts as readonly string[]) : [];
  if (hosts.length > 0) return `https://drive.google.com/made-up/${asked.code}`;
  if (control.kind === 'repeatable-text') return [wordsFor(asked.code)];
  if (control.kind === 'repeatable-fields')
    return [control.fields.map((label) => `${label}: ${wordsFor(asked.code)}`).join('\n')];
  if (control.kind === 'website-words') return 'Yes';
  const wanted = opening(definition, asked);
  if (control.kind === 'conditional-text' || asked.kind === 'yn')
    return wanted.includes('Yes') ? 'Yes' : (wanted[0] ?? 'Yes');
  if (asked.kind === 'likert') return '4';
  if (asked.kind === 'pick' || asked.kind === 'tick') {
    const alone = standAloneOptions(asked);
    const offered = choicesFor(definition, answers, asked.code).map((option) => option.code);
    const chosen =
      offered.find((code) => wanted.includes(code)) ??
      offered.find((code) => !alone.includes(code) && !asked.customDetail.includes(code)) ??
      offered[0] ??
      '';
    return asked.kind === 'tick' && chosen !== '' ? [chosen] : chosen;
  }
  return wordsFor(asked.code);
}

const followupFor = (asked: VoiceQuestion): string =>
  asked.control.kind === 'website-words'
    ? `Page URL: https://made-up.example.test/\nWords to change:\n${wordsFor(asked.code)}`
    : '';

function planned(
  definition: VoiceDefinition,
  shows: (answers: VoiceAnswers, code: string) => boolean,
): readonly Planned[] {
  const answers: Record<string, VoiceAnswer> = {};
  const plan: Planned[] = [];
  for (const [section, { questionCodes }] of definition.sections.entries()) {
    for (const code of questionCodes) {
      const question = definition.questions.find((each) => each.code === code);
      if (question === undefined || !shows(answers, code)) continue;
      const main = mainFor(definition, answers, question);
      // Nothing offered to choose from: the client leaves it.
      if (main === '') continue;
      const answer = { main, followup: followupFor(question), note: '' };
      answers[code] = answer;
      plan.push({ section, question, answer });
    }
  }
  return plan;
}

export const brandVoicePlan = (definition: VoiceDefinition): readonly Planned[] =>
  planned(definition, (answers, code) => questionShows(definition, answers, code));

export const websitePlan = (definition: WebsiteDefinition = WEBSITE_V1): readonly Planned[] =>
  planned(definition, (answers, code) => websiteQuestionShows(definition, answers, code));

export const answersOf = (plan: readonly Planned[]): VoiceAnswers =>
  Object.fromEntries(plan.map(({ question, answer }) => [question.code, answer]));

/** The questions whose kept answer is not the one typed: what the client lost, by code. */
export function lostAnswers(plan: readonly Planned[], kept: VoiceAnswers): readonly string[] {
  return plan
    .filter(({ question, answer }) => {
      const held = Object.hasOwn(kept, question.code) ? kept[question.code] : undefined;
      return (
        held === undefined ||
        JSON.stringify(held.main) !== JSON.stringify(answer.main) ||
        held.followup !== answer.followup
      );
    })
    .map(({ question }) => question.code);
}
