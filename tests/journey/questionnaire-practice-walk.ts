// SPDX-License-Identifier: AGPL-3.0-only
//
// The practice run's steps (`questionnaire-practice-run.ts`), in two browsers: the teammate's and
// the made-up client's. The teammate gives the client a login; the client opens the mailed links,
// sets a password, chooses about AI, answers both forms, loses answers and has some refused on the
// way, and submits; the teammate reads the answers to both forms on the client's card; the client
// is refused everywhere else. Answers are compared word for word with what the server gives back.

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
  sectionToLose,
  submit,
  type Form,
  type Walk,
} from './questionnaire-practice-form.ts';
import { giveLogin, readOnCard, signIn } from './questionnaire-practice-pages.ts';
import { choiceKept, savedAfterRefusal } from './questionnaire-practice-recovery.ts';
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

/** A made-up machine, which no name service knows. */
const ELSEWHERE = 'https://elsewhere.example.test';

/** Each browser is sent to another machine and is stopped and noted: an empty list means none. */
async function stoppedElsewhere(pages: readonly Page[], outside: string[]): Promise<void> {
  for (const page of pages) {
    // eslint-disable-next-line no-await-in-loop -- one browser after the other
    const tab = await page.context().newPage();
    // eslint-disable-next-line no-await-in-loop -- one browser after the other
    const went = await tab.goto(ELSEWHERE).then(
      () => true,
      () => false,
    );
    // eslint-disable-next-line no-await-in-loop -- one browser after the other
    await tab.close();
    must(!went && outside.pop() === ELSEWHERE, 'a browser could ask another machine unseen');
  }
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

/** From the mailed invitation to the client's own questionnaire, and the choice beside it. */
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
  await walk.step(
    'The AI permission switch recovers after a lost connection',
    page,
    async () => await choiceKept(page),
  );
}

/** One form: answers lost and one refused on the way, the rest answered, a reload, the submit. */
async function fillsIn(page: Page, copy: PrivateCopy, walk: Walk, form: Form): Promise<void> {
  const section = sectionToLose(form);
  await walk.step(`Lost ${form.name} answers keep every typed word`, page, async () => {
    if (new URL(page.url()).pathname !== form.address)
      await page.goto(`${copy.web}${form.address}`);
    await page.locator(form.ready).waitFor();
    await openSection(page, form, section);
    const said = await loseAnswers(page, form, section, walk);
    await closeSection(page, form);
    return said;
  });
  await walk.step(`A refused ${form.name} answer is saved by Try again`, page, async () => {
    await openSection(page, form, section);
    const said = await savedAfterRefusal(page, form, section);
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
    "The team reads the website answers on the client's card",
    team,
    async () => await readOnCard(team, copy, website),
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
    await stoppedElsewhere([team, page], outside);
    return 'two messages, both to the made-up contact in the mock mail; neither browser asked for another machine, and each was stopped when sent to one';
  });
}
