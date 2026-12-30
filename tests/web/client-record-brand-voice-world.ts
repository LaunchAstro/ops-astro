// SPDX-License-Identifier: AGPL-3.0-only
//
// The made-up client of the brand voice cases on a client's record, and `questionnaire.get`'s
// answer for it, counted by section as the server counts.

import { VOICE_V5, voiceQuestion } from '../../packages/core-records/src/voice/index.ts';

export const CLIENT: { readonly clientId: string; readonly name: string } = {
  clientId: '7a3c1f0e-0000-4000-8000-000000000001',
  name: 'Harbour Physio',
};

export interface Said {
  readonly main: string | readonly string[];
  readonly followup: string;
  readonly note: string;
}

export const said = (main: string | readonly string[], followup = '', note = ''): Said => ({
  main,
  followup,
  note,
});

export const sectionOf = (code: string): string => voiceQuestion(VOICE_V5, code)?.section ?? '';

/** The progress the server sends, by section, as `questionnaire.get` counts it. */
function progressOf(answered: Readonly<Record<string, number>>) {
  const sections = VOICE_V5.sections.map((section) => ({
    section: section.title,
    answered: answered[section.title] ?? 0,
    total: section.questionCodes.length,
  }));
  const done = sections.reduce((sum, one) => sum + one.answered, 0);
  return {
    sections,
    answered: done,
    total: VOICE_V5.questions.length,
    required: 117,
    remaining: Math.max(0, 117 - done),
    ready: done >= 117,
  };
}

/** `questionnaire.get`'s answer for the made-up client. */
export function questionnaireOf(options: {
  readonly answers?: Readonly<Record<string, Said>>;
  readonly history?: Readonly<Record<string, readonly unknown[]>>;
  readonly submissions?: readonly unknown[];
}): object {
  const answers = options.answers ?? {};
  const answered: Record<string, number> = {};
  for (const code of Object.keys(answers)) {
    answered[sectionOf(code)] = (answered[sectionOf(code)] ?? 0) + 1;
  }
  return {
    ok: true,
    questionnaire: {
      clientId: CLIENT.clientId,
      version: VOICE_V5.version,
      archived: false,
      recordId: Object.keys(answers).length === 0 ? null : 'b5d1c2a0-0000-4000-8000-0000000000aa',
      answers,
      shows: VOICE_V5.questions.map((question) => question.code),
      followups: [],
      progress: progressOf(answered),
      submissions: options.submissions ?? [],
      history: options.history ?? {},
    },
  };
}
