// SPDX-License-Identifier: AGPL-3.0-only
//
// The practice run's steps (`questionnaire-practice-run.ts`), in two browsers: the teammate's and
// the made-up client's. The teammate gives the client a login; the client opens the mailed links,
// sets a password, answers both forms, loses answers on the way and submits; the teammate reads
// them; the client is refused everywhere else. Every step looks at what the page shows, and the
// answers are compared word for word with what the server gives back after a reload.

import { setTimeout as pause } from 'node:timers/promises';
import type { Browser, BrowserContext, Page } from 'playwright';
import {
  answerForm,
  closeSection,
  formsOf,
  keptAfterReload,
  loseAnswers,
  must,
  openSection,
  submit,
  typedAtFirst,
  type Form,
  type Walk,
} from './questionnaire-practice-form.ts';
import { giveLogin, readOnCard, readPreview, signIn } from './questionnaire-practice-pages.ts';
import { refusedElsewhere } from './questionnaire-practice-separation.ts';
import type { SignIn } from './questionnaire-practice-sign-in.ts';
import type { PrivateCopy } from './questionnaire-practice-stack.ts';
import { holdSecret } from './redact.ts';

const VIEWPORT = { width: 1280, height: 900 };

/** A browser of its own that reaches this machine alone; what it asked elsewhere is kept. */
async function openBrowser(browser: Browser, outside: string[]): Promise<Page> {
  const context: BrowserContext = await browser.newContext({ viewport: VIEWPORT });
  context.setDefaultTimeout(15_000);
  await context.route(
    (url) => url.protocol.startsWith('http') && url.hostname !== '127.0.0.1',
    async (route) => {
      outside.push(new URL(route.request().url()).origin);
      await route.abort();
    },
  );
  return await context.newPage();
}

/** The link in the one message mailed to `address` that opens `path`, once it arrives. */
async function mailedLink(copy: PrivateCopy, address: string, path: string): Promise<string> {
  // The mail worker looks every 15 s; three looks and a margin.
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    const links = copy.mail.outbox.flatMap(({ body }) => {
      const message = JSON.parse(body) as { readonly to?: unknown; readonly text?: unknown };
      const link = /https?:\/\/\S+/u.exec(String(message.text))?.[0] ?? '';
      return [message.to].flat().includes(address) && link.includes(path) ? [link] : [];
    });
    must(links.length < 2, `${String(links.length)} messages carry a ${path} link, not one`);
    if (links[0] !== undefined) {
      must(links[0].startsWith(`${copy.web}${path}#`), 'the mailed link is not on this copy');
      holdSecret(links[0].slice(links[0].indexOf('#') + 1));
      return links[0];
    }
    // eslint-disable-next-line no-await-in-loop -- waiting for the mail
    await pause(500);
  }
  throw new Error(`no mail with a ${path} link arrived in 60 s`);
}

/** From the mailed invitation to the client's own questionnaire. */
async function joins(page: Page, copy: PrivateCopy, walk: Walk, voice: Form): Promise<void> {
  const client: SignIn = {
    email: copy.contact.email,
    password: holdSecret('a made-up first password 41c9'),
  };
  await walk.step('The client opens the mailed invitation and accepts it', page, async () => {
    await page.goto(await mailedLink(copy, client.email, '/enrol/'));
    await page.getByRole('button', { name: 'Accept the invitation' }).click();
    await page.locator('[data-screen="enrol"][data-stage="accepted-client"]').waitFor();
    must(!page.url().includes('#'), 'the link stayed in the address bar');
    return 'one message in the mock mail, its link opened and accepted';
  });
  await walk.step('The client sets a password from the second mail', page, async () => {
    await copy.makeLogins();
    await page.goto(await mailedLink(copy, client.email, '/password/'));
    await page.fill('#password-set-password', client.password);
    await page.fill('#password-set-again', client.password);
    await page.getByRole('button', { name: 'Set the password' }).click();
    await page.locator('[data-screen="password-set"][data-stage="set"]').waitFor();
    return 'the login was made and the password set';
  });
  await walk.step('The client signs in and lands on their questionnaire', page, async () => {
    await signIn(page, copy, client);
    await page.locator(voice.ready).waitFor();
    must(new URL(page.url()).pathname === voice.address, `landed on ${page.url()}`);
    return `signed in with email and password alone, on ${copy.client.name}'s questionnaire`;
  });
}

/** One form: answers lost on the way, the rest answered, a reload, the submit. */
async function fillsIn(page: Page, copy: PrivateCopy, walk: Walk, form: Form): Promise<void> {
  // The first section with two plain typed questions to lose.
  const section = form.definition.sections.findIndex(
    (_, index) => typedAtFirst(form, index).length >= 2,
  );
  await walk.step(`Lost ${form.name} answers keep every typed word`, page, async () => {
    if (new URL(page.url()).pathname !== form.address)
      await page.goto(`${copy.web}${form.address}`);
    await page.locator(form.ready).waitFor();
    await openSection(page, form, section);
    const said = await loseAnswers(page, form, section, walk);
    await closeSection(page, form);
    return said;
  });
  await walk.step(`The client answers the ${form.name} form and reloads`, page, async () => {
    await answerForm(page, form);
    return await keptAfterReload(page, form);
  });
  await walk.step(
    `The client submits the ${form.name} form`,
    page,
    async () => await submit(page, form),
  );
}

export async function walkQuestionnaire(
  browser: Browser,
  copy: PrivateCopy,
  walk: Walk,
): Promise<void> {
  const outside: string[] = [];
  const team = await openBrowser(browser, outside);
  const page = await openBrowser(browser, outside);
  const { voice, website } = formsOf(copy.client.id);
  await walk.step(
    "The team gives the client's contact a login",
    team,
    async () => await giveLogin(team, copy),
  );
  await joins(page, copy, walk, voice);
  await fillsIn(page, copy, walk, voice);
  await fillsIn(page, copy, walk, website);
  await walk.step(
    "The team reads the brand voice answers on the client's card",
    team,
    async () => await readOnCard(team, copy, voice),
  );
  await walk.step(
    "The team reads the website answers on the form's page",
    team,
    async () => await readPreview(team, copy, website),
  );
  await walk.step(
    "The client is refused on another client's pages and on staff pages",
    page,
    async () => await refusedElsewhere({ page, team, copy, form: voice }),
  );
  await walk.step('The browsers and the mail stayed on this machine', page, async () => {
    const mailed = copy.mail.received.length;
    must(mailed === 2, `${String(mailed)} messages reached the mock mail, not two`);
    must(outside.length === 0, `the browsers asked for ${[...new Set(outside)].join(', ')}`);
    return await Promise.resolve(
      'two messages, both to the made-up contact in the mock mail; neither browser asked for another machine',
    );
  });
}
