// SPDX-License-Identifier: AGPL-3.0-only
//
// The voice app's two fictional website samples (voice-generator website-onboarding/sample/*/
// website-answers.json at 0cef403) are written by source_id with option keys or option text, the
// way its handoff reads them. The form stores answers by question code with option codes. This
// turns a sample into the form's answers, as the handoff's resolve_option and the app's
// encodeFields do: a pick or tick value is matched to an option by key, then code, then text or key
// with case and punctuation ignored, and kept as written when nothing matches; a row given as an
// object is encoded "Label: value" per field. The same function feeds the voice app's own rules
// for the expected counts (see website-onboarding-samples.test.ts), so both sides score one input.

interface RawOption {
  readonly code: string;
  readonly key?: string;
  readonly text: string;
}
interface RawQuestion {
  readonly code: string;
  readonly source_id: string;
  readonly type: string;
  readonly control?: string;
  readonly row_fields?: readonly string[];
  readonly options: readonly RawOption[];
}
interface SampleEntry {
  readonly main?: unknown;
  readonly followup?: string;
}
export interface SampleAnswer {
  readonly main: string | string[];
  readonly followup: string;
  readonly note: string;
}

const norm = (text: string): string =>
  text
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/gu, ' ')
    .trim();

function optionCode(question: RawQuestion, value: string): string {
  const options = question.options;
  const exact =
    options.find((option) => option.key === value) ??
    options.find((option) => option.code === value) ??
    options.find(
      (option) => norm(option.text) === norm(value) || norm(option.key ?? '') === norm(value),
    );
  return exact?.code ?? value;
}

const encodeFields = (fields: readonly string[], row: Readonly<Record<string, unknown>>): string =>
  fields
    .map((label) => {
      const value = typeof row[label] === 'string' ? (row[label] as string) : '';
      return `${label}: ${value.replaceAll('\\', '\\\\').replaceAll('\n', '\\n')}`;
    })
    .join('\n');

function mainOf(question: RawQuestion, main: unknown): string | string[] {
  if (question.control === 'repeatable-fields' && Array.isArray(main)) {
    return main.map((row: unknown) =>
      typeof row === 'string'
        ? row
        : encodeFields(question.row_fields ?? [], row as Record<string, unknown>),
    );
  }
  if (question.type === 'pick' && typeof main === 'string') return optionCode(question, main);
  if (question.type === 'tick' && Array.isArray(main))
    return main.map((value: unknown) => optionCode(question, String(value)));
  if (Array.isArray(main)) return main.map(String);
  return typeof main === 'string' ? main : '';
}

/** A sample's answers by question code, in the form's { main, followup, note } shape. */
export function sampleAnswers(
  bank: { readonly questions: readonly RawQuestion[] },
  sample: { readonly answers: Readonly<Record<string, SampleEntry>> },
): Record<string, SampleAnswer> {
  const bySource = new Map(bank.questions.map((question) => [question.source_id, question]));
  const answers: Record<string, SampleAnswer> = {};
  for (const [sourceId, entry] of Object.entries(sample.answers)) {
    const question = bySource.get(sourceId);
    if (question === undefined) throw new Error(`sample names ${sourceId}, not in the bank`);
    answers[question.code] = {
      main: mainOf(question, entry.main),
      followup: entry.followup ?? '',
      note: '',
    };
  }
  return answers;
}
