// SPDX-License-Identifier: AGPL-3.0-only
//
// The teammate's side of the practice run's walk, and the sign-in both people use.

import type { Page } from 'playwright';
import { lostAnswers } from './questionnaire-made-up-answers.ts';
import { must, readBy, type Form } from './questionnaire-practice-form.ts';
import type { SignIn } from './questionnaire-practice-sign-in.ts';
import type { PrivateCopy } from './questionnaire-practice-stack.ts';

export const cardAt = (clientId: string): string => `/clients/?client=${clientId}&view=card`;

export async function signIn(page: Page, copy: PrivateCopy, who: SignIn): Promise<void> {
  await page.goto(`${copy.web}/sign-in`);
  await page.fill('#signin-email', who.email);
  await page.fill('#signin-password', who.password);
  await page.click('form.signin__form button[type="submit"]');
  await page.waitForFunction(() => window.location.pathname !== '/sign-in');
}

export async function openCard(page: Page, copy: PrivateCopy): Promise<void> {
  await page.goto(`${copy.web}${cardAt(copy.client.id)}`);
  await page.locator(`[data-client-record="${copy.client.id}"]`).waitFor();
}

/** The teammate signs in and gives the contact a login from the client's card. */
export async function giveLogin(page: Page, copy: PrivateCopy): Promise<string> {
  await signIn(page, copy, copy.team);
  await openCard(page, copy);
  const chip = page.locator(`[data-contact-chip="${copy.contact.personId}"]`);
  // A press on the open card's chip would close it.
  if ((await chip.getAttribute('aria-pressed')) !== 'true') await chip.click();
  await page.locator('[data-login-give]').click();
  await page.locator('[data-client-login="pending"]').waitFor();
  return "the contact's card says they have been invited";
}

/** The teammate reads the brand voice answers on the client's card. */
export async function readOnCard(page: Page, copy: PrivateCopy, form: Form): Promise<string> {
  const { answers } = await readBy(page, form, async () => await openCard(page, copy));
  const missing = lostAnswers(form.plan, answers);
  must(missing.length === 0, `not on the client's card: ${missing.join(', ')}`);
  const section = page.locator('[data-brand-voice]');
  const progress = await section.locator('[data-brand-voice-progress]').innerText();
  const count = String(form.plan.length);
  must(progress.startsWith(`${count} of `), `the card says "${progress}", not ${count} answered`);
  const dates = await section.locator('[data-brand-voice-submissions]').innerText();
  must(dates.startsWith('Submitted '), `the card says "${dates}"`);
  const typed = form.plan.find(({ question }) => question.kind === 'short');
  if (typed === undefined) throw new Error('no typed answer to read');
  const title = form.definition.sections[typed.section]?.title ?? '';
  await section.locator(`[data-voice-answers="${title}"] > summary`).click();
  const row = section.locator(`[data-question="${typed.question.code}"]`);
  const words = [typed.answer.main].flat()[0] ?? '';
  must((await row.innerText()).includes(words), "the client's words are not on the card");
  await row.scrollIntoViewIfNeeded();
  return `${progress}; ${dates}; the client's own words read on the card`;
}

/** The teammate reads the website answers on the form's own page, which is a preview to them. */
export async function readPreview(page: Page, copy: PrivateCopy, form: Form): Promise<string> {
  const open = async (): Promise<unknown> => await page.goto(`${copy.web}${form.address}`);
  const { answers } = await readBy(page, form, open);
  const missing = lostAnswers(form.plan, answers);
  must(missing.length === 0, `not given to the team: ${missing.join(', ')}`);
  await page.locator('[data-website-mode="preview"]').waitFor();
  return `${String(form.plan.length)} website answers read on the form's own page, as a preview`;
}
