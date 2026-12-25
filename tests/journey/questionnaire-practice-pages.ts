// SPDX-License-Identifier: AGPL-3.0-only
//
// What the practice run's walk does outside the forms: the teammate's own pages, and the pages
// and requests the client must be refused.

import type { Page, Request } from 'playwright';
import { lostAnswers } from './questionnaire-made-up-answers.ts';
import { must, readBy, type Form } from './questionnaire-practice-form.ts';
import type { SignIn } from './questionnaire-practice-sign-in.ts';
import type { PrivateCopy } from './questionnaire-practice-stack.ts';

const cardAt = (clientId: string): string => `/clients/?client=${clientId}&view=card`;

export async function signIn(page: Page, copy: PrivateCopy, who: SignIn): Promise<void> {
  await page.goto(`${copy.web}/sign-in`);
  await page.fill('#signin-email', who.email);
  await page.fill('#signin-password', who.password);
  await page.click('form.signin__form button[type="submit"]');
  await page.waitForFunction(() => window.location.pathname !== '/sign-in');
}

async function openCard(page: Page, copy: PrivateCopy): Promise<void> {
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

/** Ask the API as the page's own session does, with another body; the status and the words back. */
async function askAs(
  page: Page,
  like: Request,
  path: string,
  body: object,
): Promise<{ readonly status: number; readonly text: string }> {
  const headers = Object.fromEntries(
    Object.entries(like.headers()).filter(
      ([name]) => name === 'content-type' || name.startsWith('x-ops-astro-'),
    ),
  );
  const url = like.url().replace('/questionnaire/get', path);
  return await page.evaluate(
    async (ask) => {
      const answer = await window.fetch(ask.url, {
        method: 'POST',
        headers: ask.headers,
        body: JSON.stringify(ask.body),
      });
      return { status: answer.status, text: await answer.text() };
    },
    { url, headers, body },
  );
}

/** Every page that is not the client's own refuses it and names no one else. */
async function pagesRefused(page: Page, copy: PrivateCopy): Promise<number> {
  const { client, other } = copy;
  const pages = [
    `/portal/${other.id}/brand-voice/`,
    `/portal/${other.id}/website/`,
    `/portal/${other.id}/brand-voice/references/`,
    '/clients/',
    cardAt(client.id),
    cardAt(other.id),
    '/tasks/',
    '/docs/',
  ];
  for (const address of pages) {
    // eslint-disable-next-line no-await-in-loop -- one page after the other
    await page.goto(`${copy.web}${address}`);
    // eslint-disable-next-line no-await-in-loop -- one page after the other
    await page.locator('[data-client-frame] [data-outcome="denied"]').waitFor();
    // eslint-disable-next-line no-await-in-loop -- one page after the other
    const shown = await page.locator('body').innerText();
    must(!shown.includes(other.name), `${address} names the other client`);
  }
  return pages.length;
}

/** The client is refused by every page that is not its own, and by the server behind each. */
export async function refusedElsewhere(page: Page, copy: PrivateCopy, form: Form): Promise<string> {
  const { client, other } = copy;
  const open = async (): Promise<unknown> => await page.goto(`${copy.web}${form.address}`);
  const { request } = await readBy(page, form, open);
  const pages = await pagesRefused(page, copy);
  // The same session, asking the server itself: its own answers are served, so a refusal is one.
  const own = await askAs(page, request, '/questionnaire/get', { clientId: client.id });
  must(own.status === 200, `its own answers were refused (${String(own.status)})`);
  const asks: readonly (readonly [string, object])[] = [
    ['/questionnaire/get', { clientId: other.id }],
    ['/questionnaire/get', { clientId: other.id, form: 'website_onboarding' }],
    ['/record/get', { recordId: other.id }],
    ['/record/get', { recordId: client.id }],
    ['/client_login/get', { clientId: client.id }],
    ['/invitation/list', {}],
  ];
  for (const [path, body] of asks) {
    // eslint-disable-next-line no-await-in-loop -- one ask after the other
    const answer = await askAs(page, request, path, body);
    // A refusal, never a fault: a server error would refuse everyone and prove nothing.
    must(
      answer.status >= 400 && answer.status < 500,
      `${path} answered ${String(answer.status)} to the client`,
    );
    must(!answer.text.includes(other.name), `${path} names the other client`);
  }
  return `${String(pages)} pages and ${String(asks.length)} direct requests refused; its own answers still open`;
}
