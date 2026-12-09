// SPDX-License-Identifier: AGPL-3.0-only
//
// Whether a value is a valid answer to its brand voice question (#2714): the answer's shape and
// sizes, then its question's kind and control, as the voice app's screens write them. A refusal
// names the question and never repeats the value sent (#2715). Text Postgres cannot keep, a
// NUL or an unpaired surrogate, is refused here too. The server checks every write here before
// it stores one.

import type { VoiceDefinition, VoiceQuestion } from './definition.ts';
import {
  choicesFor,
  standAloneOptions,
  voiceQuestion,
  type VoiceAnswer,
  type VoiceAnswers,
} from './rules.ts';

export type VoiceAnswerCheck =
  | { readonly ok: true; readonly value: VoiceAnswer }
  | {
      readonly ok: false;
      readonly code: 'VOICE_ANSWER_REFUSED';
      readonly questionCode: string;
      readonly reason: string;
    };

/** The longest text one answer part holds, and the most rows a list answer holds. */
export const VOICE_MAX_TEXT = 20_000;
export const VOICE_MAX_ROWS = 200;
const YN: ReadonlySet<string> = new Set(['', 'Yes', 'No', 'Not sure']);
const LIKERT: ReadonlySet<string> = new Set(['', '1', '2', '3', '4', '5']);
/** A surrogate standing alone: under the `u` flag a paired one is one code point, unmatched. */
const LONE_SURROGATE = /[\uD800-\uDFFF]/u;

/** Whether jsonb keeps this text as sent: it holds no NUL and no unpaired surrogate. */
const keepable = (text: string): boolean => !text.includes('\u0000') && !LONE_SURROGATE.test(text);

// A repeatable-fields row is "Label: value" per field, one per line, with backslashes and line
// breaks escaped; the voice app's decodeFields reads it the same way.
function rowDecodes(fields: readonly string[], row: string): boolean {
  if (row === '') return true;
  const lines = row.split('\n');
  if (
    lines.length !== fields.length ||
    !fields.every((label, i) => lines[i]?.startsWith(`${label}: `))
  )
    return false;
  return fields.every(
    (label, i) =>
      !/\\(?:[^\\n]|$)/u.test(
        (lines[i] ?? '').slice(label.length + 2).replaceAll(/\\(?:\\|n)/gu, ''),
      ),
  );
}

// A control's own rule, or undefined when the question's kind decides.
function controlProblem(
  control: VoiceQuestion['control'],
  main: VoiceAnswer['main'],
): string | null | undefined {
  const one = typeof main === 'string';
  switch (control.kind) {
    case 'website-words':
    case 'conditional-text':
      return one && YN.has(main) ? null : 'main must be Yes, No or Not sure';
    case 'repeatable-text':
      return null;
    case 'repeatable-lines':
      return one ? null : 'main must be text, one entry per line';
    case 'repeatable-fields':
      if (one) return main === '' ? null : 'main must be a list of rows';
      return main.every((row) => rowDecodes(control.fields, row))
        ? null
        : `each row must give ${control.fields.join(', ')}`;
    case 'dependent-priority':
    case 'paragraph-columns':
    case 'default':
      return undefined;
  }
}

function tickProblem(
  asked: VoiceQuestion,
  offered: readonly string[],
  main: readonly string[],
): string | null {
  const unknown = main.find((code) => !offered.includes(code));
  if (unknown !== undefined) return 'a ticked option is not offered';
  if (new Set(main).size !== main.length) return 'an option is ticked twice';
  const alone = standAloneOptions(asked);
  return main.length > 1 && main.some((code) => alone.includes(code))
    ? 'an exclusive option is ticked with another'
    : null;
}

/** Why a main value is wrong for its question, or null when it is right. */
function mainProblem(
  definition: VoiceDefinition,
  answers: VoiceAnswers,
  asked: VoiceQuestion,
  main: VoiceAnswer['main'],
): string | null {
  const controlled = controlProblem(asked.control, main);
  if (controlled !== undefined) return controlled;
  const offered = () => choicesFor(definition, answers, asked.code).map((option) => option.code);
  const one = typeof main === 'string';
  switch (asked.kind) {
    case 'yn':
      return one && YN.has(main) ? null : 'main must be Yes, No or Not sure';
    case 'short':
    case 'line':
      return one ? null : 'main must be text';
    case 'likert':
      return one && LIKERT.has(main) ? null : 'main must be 1 to 5';
    case 'pick':
      if (!one) return 'main must be one option code';
      return main === '' || offered().includes(main) ? null : 'the option chosen is not offered';
    case 'tick':
      if (one) return main === '' ? null : 'main must be a list of option codes';
      return tickProblem(asked, offered(), main);
  }
}

/** Checks one answer against its question: shape, sizes, then its kind and control. */
export function checkVoiceAnswer(
  definition: VoiceDefinition,
  answers: VoiceAnswers,
  code: string,
  value: unknown,
): VoiceAnswerCheck {
  const refuse = (reason: string): VoiceAnswerCheck => ({
    ok: false,
    code: 'VOICE_ANSWER_REFUSED',
    questionCode: code,
    reason: `${code}: ${reason}`,
  });
  const asked = voiceQuestion(definition, code);
  if (asked === undefined) return refuse(`not a question in ${definition.version}`);
  if (value === null || typeof value !== 'object' || Array.isArray(value))
    return refuse('the answer is not an object');
  const keys = Object.keys(value).toSorted();
  if (keys.join() !== 'followup,main,note')
    return refuse('the answer must hold main, followup and note only');
  const { main, followup, note } = value as Record<string, unknown>;
  if (typeof followup !== 'string' || typeof note !== 'string')
    return refuse('followup and note must be text');
  // Array.from reads a hole as undefined, so a sparse list is refused here, never skipped (S2729-1).
  const rows: unknown[] = Array.isArray(main) ? Array.from(main as unknown[]) : [main];
  if (!rows.every((row) => typeof row === 'string'))
    return refuse('main must be text or a list of text');
  if (rows.length > VOICE_MAX_ROWS) return refuse(`main holds over ${VOICE_MAX_ROWS} rows`);
  if ([...(rows as string[]), followup, note].some((part) => part.length > VOICE_MAX_TEXT))
    return refuse(`a part is over ${VOICE_MAX_TEXT} characters`);
  if (![...(rows as string[]), followup, note].every((part) => keepable(part)))
    return refuse('a part holds a character that cannot be kept');
  const checked: VoiceAnswer = {
    main: Array.isArray(main) ? [...(main as string[])] : (main as string),
    followup,
    note,
  };
  const problem = mainProblem(definition, answers, asked, checked.main);
  return problem === null ? { ok: true, value: checked } : refuse(problem);
}

/** The answers with one answer checked and set. Every other answer is kept as it was. */
export function applyVoiceAnswer(
  definition: VoiceDefinition,
  answers: VoiceAnswers,
  code: string,
  value: unknown,
):
  { readonly ok: true; readonly answers: VoiceAnswers } | Extract<VoiceAnswerCheck, { ok: false }> {
  const checked = checkVoiceAnswer(definition, answers, code, value);
  return checked.ok ? { ok: true, answers: { ...answers, [code]: checked.value } } : checked;
}
