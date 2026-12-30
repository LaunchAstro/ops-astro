// SPDX-License-Identifier: AGPL-3.0-only
//
// The brand voice questionnaire's rules (#2714): for a definition and a set of answers, what
// shows, a dependent question's choices, what an exclusive option clears, progress and readiness
// (`check.ts` holds whether a value is valid for its question). Ported from the voice app at e7f9870
// (src/questionnaire-controls.ts, src/questionnaire.ts and the question card in src/App.tsx),
// so a client sees the same questions here as there. Pure: the server and the screens both call
// it, and no rule deletes an answer. A hidden question's answer is kept and still counts.

import type { VoiceDefinition, VoiceOption, VoiceQuestion } from './definition.ts';

// The screens enter this folder here, so a voice pack's parts (#4207) are handed on from here too.
export { VOICE_PACK_PARTS } from './pack-shape.ts';

/** One answer, in the voice app's shape. */
export interface VoiceAnswer {
  readonly main: string | readonly string[];
  readonly followup: string;
  readonly note: string;
}
export type VoiceAnswers = Readonly<Record<string, VoiceAnswer>>;

/** The follow-up label when a custom-detail option has no follow-up prompt of its own. */
export const VOICE_CUSTOM_DETAIL_PROMPT = 'Which one? Tell us the name.';
/** Nesting depth past which a visible_when chain hides, as the voice app caps it. */
const MAX_DEPTH = 8;
const NONE_OF_THESE = 'None of these';

interface Index {
  readonly byCode: ReadonlyMap<string, VoiceQuestion>;
  readonly bySource: ReadonlyMap<string, VoiceQuestion>;
}
const indexes = new WeakMap<VoiceDefinition, Index>();
function indexOf(definition: VoiceDefinition): Index {
  let index = indexes.get(definition);
  if (index === undefined) {
    index = {
      byCode: new Map(definition.questions.map((question) => [question.code, question])),
      bySource: new Map(definition.questions.map((question) => [question.sourceId, question])),
    };
    indexes.set(definition, index);
  }
  return index;
}

/** The question with this code, or undefined. */
export function voiceQuestion(
  definition: VoiceDefinition,
  code: string,
): VoiceQuestion | undefined {
  return indexOf(definition).byCode.get(code);
}

export function answerOf(answers: VoiceAnswers, code: string): VoiceAnswer | undefined {
  return Object.hasOwn(answers, code) ? answers[code] : undefined;
}

export const valuesOf = (main: VoiceAnswer['main'] | undefined): readonly string[] =>
  Array.isArray(main) ? main : typeof main === 'string' && main !== '' ? [main as string] : [];

const filled = (value: unknown): boolean => typeof value === 'string' && value.trim().length > 0;

/** True when the answer holds any text: main, follow-up or note. */
export function hasVoiceAnswer(answer: VoiceAnswer | undefined): boolean {
  if (answer === undefined) return false;
  return (
    (Array.isArray(answer.main) ? answer.main.some(filled) : filled(answer.main)) ||
    filled(answer.followup) ||
    filled(answer.note)
  );
}

/**
 * Whether a question shows: it has no visible_when, or its condition holds and its parent shows
 * too, so a hidden parent's stale answer opens nothing below it. Past depth 8 it hides.
 */
export function questionShows(
  definition: VoiceDefinition,
  answers: VoiceAnswers,
  code: string,
  depth = 0,
): boolean {
  const asked = voiceQuestion(definition, code);
  if (asked === undefined) return false;
  const rule = asked.visibleWhen;
  if (rule === null) return true;
  if (depth > MAX_DEPTH) return false;
  const parent = indexOf(definition).bySource.get(rule.sourceId);
  if (parent === undefined) return false;
  const value = answerOf(answers, parent.code)?.main;
  const holds =
    typeof rule.main === 'string' && !Array.isArray(value)
      ? value === rule.main
      : valuesOf(value).some((item) =>
          (typeof rule.main === 'string' ? [rule.main] : rule.main).includes(item),
        );
  return holds && questionShows(definition, answers, parent.code, depth + 1);
}

/** A question's choices: its own options, or those built from the question it depends on. */
export function choicesFor(
  definition: VoiceDefinition,
  answers: VoiceAnswers,
  code: string,
): readonly VoiceOption[] {
  const asked = voiceQuestion(definition, code);
  if (asked === undefined) return [];
  const dependency = asked.dependency;
  if (dependency === null) return asked.options;
  const source = indexOf(definition).bySource.get(dependency.sourceId);
  if (source === undefined) return [];
  const values = valuesOf(answerOf(answers, source.code)?.main);
  if (dependency.mode === 'text-entries') {
    return [...new Set(values.filter((entry) => entry.trim()))].map((entry) => ({
      code: entry,
      text: entry,
    }));
  }
  return asked.options.filter((option) => {
    const mapped = Object.hasOwn(dependency.optionMap, option.code)
      ? dependency.optionMap[option.code]
      : undefined;
    return mapped !== undefined && values.includes(mapped);
  });
}

const customSelected = (asked: VoiceQuestion, main: VoiceAnswer['main'] | undefined): boolean =>
  valuesOf(main).some((code) => asked.customDetail.includes(code));

/** Whether the follow-up box shows: on Yes, a custom-detail option, or "Something else" in a pick. */
export function followupShows(
  definition: VoiceDefinition,
  answers: VoiceAnswers,
  code: string,
): boolean {
  const asked = voiceQuestion(definition, code);
  const answer = answerOf(answers, code);
  if (asked === undefined || answer === undefined) return false;
  const main = typeof answer.main === 'string' ? answer.main : '';
  if (asked.control.kind === 'website-words') return main === 'Yes';
  if (asked.control.kind !== 'default' && asked.control.kind !== 'conditional-text') return false;
  if (customSelected(asked, answer.main)) return true;
  if (asked.followupPrompt === '') return false;
  const picked = choicesFor(definition, answers, code).find((option) => option.code === main);
  return main === 'Yes' || (asked.kind === 'pick' && picked?.text === 'Something else');
}

/** The answer with a new main; moving off every custom-detail option clears its follow-up. */
export function withMain(
  definition: VoiceDefinition,
  code: string,
  answer: VoiceAnswer,
  main: VoiceAnswer['main'],
): VoiceAnswer {
  const asked = voiceQuestion(definition, code);
  const cleared =
    asked !== undefined && customSelected(asked, answer.main) && !customSelected(asked, main);
  return { ...answer, main, followup: cleared ? '' : answer.followup };
}

/** The option codes that stand alone in a tick: its exclusive options and "None of these". */
export function standAloneOptions(asked: VoiceQuestion): readonly string[] {
  const none = asked.options.find((option) => option.text === NONE_OF_THESE)?.code;
  return none === undefined ? asked.exclusiveOptions : [...asked.exclusiveOptions, none];
}

/** A tick answer after one box changes: an exclusive option clears the rest, any other clears it. */
export function withTick(
  definition: VoiceDefinition,
  code: string,
  answer: VoiceAnswer,
  option: string,
  checked: boolean,
): VoiceAnswer {
  const asked = voiceQuestion(definition, code);
  const selected = Array.isArray(answer.main) ? answer.main : [];
  if (asked === undefined) return answer;
  if (!checked)
    return withMain(
      definition,
      code,
      answer,
      selected.filter((value) => value !== option),
    );
  const alone = standAloneOptions(asked);
  if (alone.includes(option)) return withMain(definition, code, answer, [option]);
  return withMain(definition, code, answer, [
    ...selected.filter((value) => value !== option && !alone.includes(value)),
    option,
  ]);
}

export interface VoiceProgress {
  readonly sections: readonly {
    readonly section: string;
    readonly answered: number;
    readonly total: number;
  }[];
  readonly answered: number;
  readonly total: number;
}

/** Answered of total, per section and overall, counting every question as the voice app does. */
export function voiceProgress(definition: VoiceDefinition, answers: VoiceAnswers): VoiceProgress {
  const sections = definition.sections.map((section) => ({
    section: section.title,
    answered: section.questionCodes.filter((code) => hasVoiceAnswer(answerOf(answers, code)))
      .length,
    total: section.questionCodes.length,
  }));
  return {
    sections,
    answered: sections.reduce((sum, section) => sum + section.answered, 0),
    total: definition.questions.length,
  };
}

export interface VoiceReadiness {
  readonly answered: number;
  readonly total: number;
  readonly required: number;
  readonly remaining: number;
  readonly ready: boolean;
}

/** Ready to submit at 80 percent of the questions answered, shown or not, rounded up. */
export function voiceReadiness(definition: VoiceDefinition, answers: VoiceAnswers): VoiceReadiness {
  const { answered, total } = voiceProgress(definition, answers);
  const required = Math.ceil((total * 80) / 100);
  return {
    answered,
    total,
    required,
    remaining: Math.max(0, required - answered),
    ready: total > 0 && answered >= required,
  };
}
