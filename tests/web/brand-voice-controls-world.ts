// SPDX-License-Identifier: AGPL-3.0-only
//
// The v5 questions that draw the questionnaire's richer controls, and the sections they sit in,
// for the control screen tests. Codes are the bank's own; every answer the tests type is made up.

import type { Mounted } from '../surfaces/mount.tsx';

/** The question's card. This file reaches no database, so the bank walk can use it alone. */
const card = (code: string): string => `[data-question="${code}"]`;

export const STORY = 'Your story and your shoot';
export const SOUND = 'How you sound';
export const SELL = 'What you sell and what we may say';
export const PASTE = 'Paste and tell us';

/** Repeatable text: one offer per row. */
export const OFFERS = 'q_a51c4298157c';
/** Repeatable fields: an offer and its price per row. */
export const PRICES = 'q_ee397d1525e7';
/** Repeatable lines: one organisation or website per line. */
export const ADMIRED = 'q_42b7a4e751af';
/** Website words: Yes opens a page address and the words to change. */
export const WEBSITE = 'q_2372a45964c7';
/** Ticks the practical reasons; "None of these" stands alone. */
export const REASONS = 'q_f9fc03ee668a';
export const REASON_LOCATION = 'opt_f10827b9b638';
export const REASON_REPLIES = 'opt_32b04073f74c';
export const REASON_NONE = 'opt_cd93d5acc17c';
/** Dependent priority: built from the reasons ticked above. */
export const PRIORITY = 'q_2eb5c221f61d';
export const PRIORITY_LOCATION = 'opt_4036e3e71cba';
export const PRIORITY_REPLIES = 'opt_54474b9c8fa6';
/** Paragraph columns: three sample paragraphs, then a choice. */
export const PARAGRAPH = 'q_942948ab6b8a';
export const PARAGRAPH_CALM = 'opt_4a9beb7a7c47';
/** A searchable dropdown: the industry, from 23 choices. */
export const INDUSTRY = 'q_5698ba914d67';
export const INDUSTRY_BUILDING = 'opt_1fb4ec023155';
/** Who is in the photos: "Nobody" is an exclusive option. */
export const PEOPLE = 'q_7ae636034949';
export const PEOPLE_OWNER = 'opt_6c2d1bda1b85';
export const PEOPLE_TEAM = 'opt_208e4585b6c5';
export const PEOPLE_NOBODY = 'opt_950e9c7f1aa4';

/** The text field in a card labelled `label`. */
export const field = (code: string, label: string): string =>
  `${card(code)} [data-voice-field="${label}"] :is(input, textarea)`;

/** The words a select in the card shows as chosen. */
export const chosen = (page: Mounted, code: string): string | null | undefined =>
  page.find(`${card(code)} .sel__value`)?.textContent;

/** The words of every option a card's select offers, opened. */
export async function offered(page: Mounted, code: string): Promise<readonly string[]> {
  await page.click(`${card(code)} .sel__btn`);
  const words = page
    .all(`${card(code)} li[role="option"]`)
    .map((node) => node.textContent?.trim() ?? '');
  await page.click(`${card(code)} .sel__btn`);
  return words;
}

/** Whether the tick for `option` in the card is ticked. */
export const ticked = (page: Mounted, code: string, option: string): boolean =>
  page
    .find(`${card(code)} [data-option="${option}"] button[role="checkbox"]`)
    ?.getAttribute('aria-checked') === 'true';

export async function tick(page: Mounted, code: string, option: string): Promise<void> {
  await page.click(`${card(code)} [data-option="${option}"] button[role="checkbox"]`);
}
