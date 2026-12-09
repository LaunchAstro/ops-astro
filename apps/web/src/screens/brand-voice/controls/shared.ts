// SPDX-License-Identifier: AGPL-3.0-only
//
// What every richer control of the questionnaire is handed, and how the row answers are kept in
// an answer's `main`, written the way the voice app writes them (its
// src/questionnaire-controls.ts), so an answer copied across reads the same here: one entry per
// row; a fields row as "Label: value" lines with backslashes and line breaks escaped; lines as
// one text with a line per entry; website words as a page address and the words in the
// follow-up. A row the rules cannot read stays as it was, shown, never guessed apart.

import type {
  VoiceDefinition,
  VoiceQuestion,
} from '../../../../../../packages/core-records/src/voice/definition.ts';
import {
  valuesOf,
  type VoiceAnswer,
  type VoiceAnswers,
} from '../../../../../../packages/core-records/src/voice/rules.ts';

export interface ControlProps {
  readonly definition: VoiceDefinition;
  readonly question: VoiceQuestion;
  readonly answers: VoiceAnswers;
  readonly answer: VoiceAnswer;
  readonly disabled: boolean;
  readonly onChange: (answer: VoiceAnswer) => void;
}

export const YES_NO = ['Yes', 'No', 'Not sure'].map((value) => ({ value, label: value }));

/** The saved rows, padded with empty ones to the question's minimum. */
export function rowsOf(main: VoiceAnswer['main'], minimum: number): string[] {
  const rows = Array.isArray(main) ? [...main] : main === '' ? [] : [main as string];
  while (rows.length < minimum) rows.push('');
  return rows;
}

/** The rows to save: empty rows at the end are dropped. */
export function trimmed(rows: readonly string[]): string[] {
  const kept = [...rows];
  while (kept.at(-1) === '') kept.pop();
  return kept;
}

/** One fields row, each value escaped so a line break stays inside its field. */
export const encodeFields = (fields: readonly string[], values: readonly string[]): string =>
  fields
    .map(
      (label, index) =>
        `${label}: ${(values[index] ?? '').replaceAll('\\', '\\\\').replaceAll('\n', '\\n')}`,
    )
    .join('\n');

/** A fields row read back, or `legacy` holding the row when it is not in that shape. */
export function decodeFields(
  fields: readonly string[],
  row: string,
): { readonly values: readonly string[]; readonly legacy: string } {
  const empty = fields.map(() => '');
  if (row === '') return { values: empty, legacy: '' };
  const lines = row.split('\n');
  if (
    lines.length !== fields.length ||
    !fields.every((label, index) => lines[index]?.startsWith(`${label}: `))
  )
    return { values: empty, legacy: row };
  const encoded = fields.map((label, index) => (lines[index] ?? '').slice(label.length + 2));
  if (encoded.some((value) => /\\(?:[^\\n]|$)/u.test(value.replaceAll(/\\(?:\\|n)/gu, ''))))
    return { values: empty, legacy: row };
  return {
    values: encoded.map((value) =>
      value.replaceAll(/\\(\\|n)/gu, (_, character: string) => (character === 'n' ? '\n' : '\\')),
    ),
    legacy: '',
  };
}

/** Lines to edit: one per entry, and always an empty one last for the next entry. */
export function linesOf(main: VoiceAnswer['main']): string[] {
  const lines = (Array.isArray(main) ? main : [main]).flatMap((value) => value.split('\n'));
  return lines.at(-1) === '' ? lines : [...lines, ''];
}

/** The lines as one saved text, without the empty one kept for the next entry. */
export const writeLines = (lines: readonly string[]): string =>
  (lines.at(-1) === '' ? lines.slice(0, -1) : lines).join('\n');

export interface WebsiteWords {
  readonly choice: string;
  /** An earlier free-text answer in `main`, kept until the person chooses. */
  readonly legacy: string;
  readonly url: string;
  readonly words: string;
}

const CHOICES: ReadonlySet<string> = new Set(['Yes', 'No', 'Not sure']);

export function readWebsiteWords(answer: VoiceAnswer): WebsiteWords {
  const choice = typeof answer.main === 'string' && CHOICES.has(answer.main) ? answer.main : '';
  const legacy = choice === '' ? valuesOf(answer.main).join('\n') : '';
  const match = /^Page URL: ([^\n]*)\nWords to change:\n([\s\S]*)$/u.exec(answer.followup);
  return { choice, legacy, url: match?.[1] ?? '', words: match?.[2] ?? answer.followup };
}

export const writeWebsiteWords = (url: string, words: string): string =>
  `Page URL: ${url}\nWords to change:\n${words}`;

/** The answer after a choice: an earlier free-text answer moves into the words, never lost. */
export function chooseWebsiteWords(answer: VoiceAnswer, choice: string): VoiceAnswer {
  const saved = readWebsiteWords(answer);
  if (saved.legacy === '') return { ...answer, main: choice };
  const earlier = `Earlier saved answer:\n${saved.legacy}`;
  const words =
    saved.words === ''
      ? choice === 'Yes'
        ? saved.legacy
        : earlier
      : `${saved.words}\n\n${earlier}`;
  return { ...answer, main: choice, followup: writeWebsiteWords(saved.url, words) };
}
