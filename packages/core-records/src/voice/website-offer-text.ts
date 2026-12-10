// SPDX-License-Identifier: AGPL-3.0-only
//
// How the website form's prefill reads an answer, as the voice app's src/prefill.ts reads it at
// 0cef403: a repeatable-fields row coded as "Label: value" lines with breaks escaped (its
// encodeFields and decodeFields), a repeatable answer's rows, any answer part as one piece of
// text with a stale follow-up left out, an ABN's eleven digits and a web address's host. Pure.

import type { VoiceDefinition, VoiceQuestion } from './definition.ts';
import { answerOf, followupShows, valuesOf, type VoiceAnswer, type VoiceAnswers } from './rules.ts';

export type Row = Readonly<Record<string, string>>;
export const fieldsOf = (question: VoiceQuestion): readonly string[] =>
  question.control.kind === 'repeatable-fields' ? question.control.fields : [];
export const listed = (main: VoiceAnswer['main'] | undefined): readonly string[] =>
  valuesOf(main).filter((value) => value.trim() !== '');
export const hasContent = (answer: VoiceAnswer | undefined): boolean =>
  answer !== undefined &&
  (listed(answer.main).length > 0 || answer.followup.trim() !== '' || answer.note.trim() !== '');

/** A repeatable-fields row as the voice app writes it: "Label: value" lines, breaks escaped. */
export function encodeRow(fields: readonly string[], values: readonly string[]): string {
  return fields
    .map(
      (label, index) =>
        `${label}: ${(values[index] ?? '').replaceAll('\\', '\\\\').replaceAll('\n', '\\n')}`,
    )
    .join('\n');
}

/** A row's values by label, or null for a row that is not in its fields' shape. */
export function decodeRow(fields: readonly string[], row: string): readonly string[] | null {
  const lines = row.split('\n');
  if (
    lines.length !== fields.length ||
    !fields.every((label, i) => lines[i]?.startsWith(`${label}: `))
  )
    return null;
  const encoded = fields.map((label, i) => (lines[i] ?? '').slice(label.length + 2));
  if (encoded.some((value) => /\\(?:[^\\n]|$)/u.test(value.replaceAll(/\\(?:\\|n)/gu, ''))))
    return null;
  return encoded.map((value) =>
    value.replaceAll(/\\(\\|n)/gu, (_, character: string) => (character === 'n' ? '\n' : '\\')),
  );
}

/** A repeatable answer's rows as column maps; '*' holds a whole entry that has no columns. */
export function rowsOf(question: VoiceQuestion, main: VoiceAnswer['main']): readonly Row[] {
  const fields = fieldsOf(question);
  return listed(main).map((row) => {
    const values = fields.length === 0 ? null : decodeRow(fields, row);
    if (values === null) return { '*': row.trim() };
    return Object.fromEntries(fields.map((label, index) => [label, (values[index] ?? '').trim()]));
  });
}

export const wholeRow = (row: Row): string =>
  row['*'] ?? Object.values(row).filter(Boolean).join(', ');

/**
 * Any answer part as one piece of text: options as their text, rows one per line. `asSaved`
 * keeps what the client typed exactly as saved, its ends untrimmed, for a reader that measures it.
 */
export function textOf(
  definition: VoiceDefinition,
  answers: VoiceAnswers,
  question: VoiceQuestion,
  part: string,
  asSaved = false,
): string {
  const ends = (text: string): string => (asSaved ? text : text.trim());
  const answer = answerOf(answers, question.code);
  if (answer === undefined) return '';
  if (part === 'followup') {
    // A kept follow-up under a changed answer ("No" after "Yes, the ABN is ...") is stale.
    if (!followupShows(definition, answers, question.code)) return '';
    if (question.control.kind !== 'website-words') return ends(answer.followup);
    return ends(/^Page URL: ([^\n]*)\n/u.exec(answer.followup)?.[1] ?? '');
  }
  if (question.control.kind === 'repeatable-fields')
    return asSaved
      ? listed(answer.main).join('\n')
      : rowsOf(question, answer.main)
          .map((row) => wholeRow(row))
          .filter(Boolean)
          .join('\n');
  const values = listed(answer.main);
  if (question.kind === 'pick' || question.kind === 'tick')
    return values
      .map((code) => question.options.find((option) => option.code === code)?.text)
      .filter(Boolean)
      .join(', ');
  return values.map((value) => ends(value)).join('\n');
}

export function abnDigits(text: string): string {
  const digits = text.replaceAll(/\s/gu, '');
  return /^\d{11}$/u.test(digits) ? digits : '';
}

/** The first web address in the text, cut to its host. An email address is not one. */
export function domainOf(text: string): string {
  const url = /\bhttps?:\/\/([a-z0-9-]+(?:\.[a-z0-9-]+)+)/iu.exec(text);
  if (url !== null) return (url[1] ?? '').toLowerCase();
  const bare = /(?<![@\w.-])((?:www\.)?[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,})(?![\w@-])/iu.exec(
    text,
  );
  return (bare?.[1] ?? '').toLowerCase();
}
