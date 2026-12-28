// SPDX-License-Identifier: AGPL-3.0-only
//
// How the practice run answers a questionnaire in a browser: each question's own control, found
// as a person finds it, pressed or typed into. Both forms draw the same question cards
// (`apps/web/src/screens/brand-voice/question-card.tsx`), so both are answered here.

import type { Locator, Page } from 'playwright';
import {
  choicesFor,
  valuesOf,
  type VoiceAnswers,
} from '../../packages/core-records/src/voice/rules.ts';
import type { VoiceDefinition } from '../../packages/core-records/src/voice/definition.ts';
import type { Planned } from './questionnaire-made-up-answers.ts';

export const cardOf = (page: Page, code: string): Locator =>
  page.locator(`[data-question="${code}"]`);

/** Pick by place in the list, since two choices may share their words. */
async function pick(card: Locator, place: number): Promise<void> {
  await card.locator('.sel__btn').click();
  await card.getByRole('option').nth(place).click();
}

const press = async (control: Locator, words: string): Promise<void> => {
  await control.locator('.segmented__opt').getByText(words, { exact: true }).click();
};

/** Type the values of one repeatable row into its boxes, in the order drawn. */
async function typeRow(control: Locator, row: string, labels: number): Promise<void> {
  const values =
    labels === 0 ? [row] : row.split('\n').map((line) => line.slice(line.indexOf(': ') + 2));
  const boxes = control.locator('[data-voice-row="0"]').locator('input, textarea');
  for (const [place, value] of values.entries()) {
    // eslint-disable-next-line no-await-in-loop -- a person types one box at a time
    await boxes.nth(place).fill(value);
  }
}

/** Answer one question as planned; `answers` are the ones given before it. */
export async function answerCard(
  page: Page,
  definition: VoiceDefinition,
  answers: VoiceAnswers,
  { question, answer }: Planned,
): Promise<void> {
  const card = cardOf(page, question.code);
  const control = card.locator('[data-voice-control]');
  const [first = ''] = valuesOf(answer.main);
  switch (question.control.kind) {
    case 'repeatable-text':
    case 'repeatable-lines':
      return await typeRow(control, first, 0);
    case 'repeatable-fields':
      return await typeRow(control, first, question.control.fields.length);
    case 'website-words': {
      await press(control, first);
      const [address = '', , ...words] = answer.followup.split('\n');
      await control.locator('input').fill(address.slice('Page URL: '.length));
      return await control.locator('textarea').fill(words.join('\n'));
    }
    case 'conditional-text':
      return await press(control, first);
    case 'dependent-priority':
    case 'paragraph-columns':
    case 'default':
  }
  switch (question.kind) {
    case 'yn':
    case 'likert':
      return await press(control, first);
    case 'pick': {
      const offered = choicesFor(definition, answers, question.code);
      return await pick(
        control,
        offered.findIndex((option) => option.code === first),
      );
    }
    case 'tick':
      return await control.locator(`[data-option="${first}"]`).getByRole('checkbox').click();
    case 'short':
    case 'line':
      return await control.locator('input, textarea').fill(first);
  }
}
