// SPDX-License-Identifier: AGPL-3.0-only
//
// What the practice run's client must be refused: the pages, which the app itself refuses, and
// the requests behind them, which the server does. Each request is one the server really serves:
// the teammate, or the client for its own answers, makes the same one and is answered, so a
// refusal is the server's judgement of who asked, never a wrong address or a badly made request.
// And what the teammate is given that no page shows them yet: the website answers.

import { randomUUID } from 'node:crypto';
import type { Page, Request } from 'playwright';
import type { VoiceAnswers } from '../../packages/core-records/src/voice/rules.ts';
import { WEBSITE_V1 } from '../../packages/core-records/src/voice/website-definition.ts';
import { lostAnswers } from './questionnaire-made-up-answers.ts';
import { must, readBy, typedAtFirst, type Form } from './questionnaire-practice-form.ts';
import { cardAt, openCard } from './questionnaire-practice-pages.ts';
import type { PrivateCopy } from './questionnaire-practice-stack.ts';

/** The server's words for "not yours": no right to it, or no such thing for you. */
const NOT_YOURS: ReadonlySet<unknown> = new Set(['SCOPE_NOT_GRANTED', 'NOT_FOUND']);

interface Answer {
  readonly status: number;
  readonly text: string;
  readonly body: Readonly<Record<string, unknown>>;
}

/** Someone signed in, as they ask the server: their page, and a request it made. */
interface Asker {
  readonly page: Page;
  readonly like: Request;
}

/** Ask the server as the page's own session does, with another address and body. */
async function askAs(
  { page, like }: Asker,
  path: string,
  sent: Readonly<Record<string, unknown>>,
): Promise<Answer> {
  const headers = Object.fromEntries(
    Object.entries(like.headers()).filter(
      ([name]) => name === 'content-type' || name.startsWith('x-ops-astro-'),
    ),
  );
  const url = like.url().replace('/questionnaire/get', path);
  const answer = await page.evaluate(
    async (ask) => {
      const got = await window.fetch(ask.url, {
        method: 'POST',
        headers: ask.headers,
        body: JSON.stringify(ask.body),
      });
      return { status: got.status, text: await got.text() };
    },
    { url, headers, body: sent },
  );
  let body: Answer['body'] = {};
  try {
    body = JSON.parse(answer.text) as Answer['body'];
  } catch {
    // Not a body the server wrote: the caller sees no code in it.
  }
  return { ...answer, body };
}

/**
 * The website answers, asked of the server on the teammate's own sign-in and compared with what
 * the client typed. The request is the card's own brand voice read, sent for the other form.
 */
export async function givenToTeam(
  team: Page,
  copy: PrivateCopy,
  { voice, website }: { readonly voice: Form; readonly website: Form },
): Promise<string> {
  const { request } = await readBy(team, voice, async () => await openCard(team, copy));
  const asked = { clientId: copy.client.id, form: 'website_onboarding' };
  const { status, body } = await askAs({ page: team, like: request }, '/questionnaire/get', asked);
  must(status === 200, `the teammate was answered ${String(status)} ${String(body['code'])}`);
  const { answers } = body['questionnaire'] as { readonly answers: VoiceAnswers };
  const missing = lostAnswers(website.plan, answers);
  must(missing.length === 0, `not given to the team: ${missing.join(', ')}`);
  return `the server gave the teammate all ${String(website.plan.length)} answers word for word; no page shows them to the team yet (#3911)`;
}

/**
 * The app draws its refusal in place of every page that is not the client's own, and names no one
 * else. These pages ask the server nothing; what it would answer is asked below.
 */
async function pagesRefused(page: Page, copy: PrivateCopy): Promise<number> {
  const { client, other } = copy;
  const pages = [
    `/portal/${other.id}/brand-voice/`,
    `/portal/${other.id}/website/`,
    `/portal/${other.id}/brand-voice/references/`,
    `/portal/${other.id}/brand-voice/roadmap/`,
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

type Ask = readonly [path: string, body: Readonly<Record<string, unknown>>];

/** The reads behind the pages refused, each as its page makes it. */
const readsOf = (client: string, other: string): readonly Ask[] => [
  ['/questionnaire/get', { clientId: other }],
  ['/questionnaire/get', { clientId: other, form: 'website_onboarding' }],
  ['/reference/list', { clientId: other }],
  ['/client/ai_permission', { clientId: other }],
  ['/record/get', { recordId: other }],
  ['/record/get', { recordId: client }],
  ['/client_login/get', { clientId: client }],
  ['/client/board', {}],
  ['/invitation/list', {}],
  ['/task/board', { board: null }],
  ['/docs/tree', {}],
];

async function refusedTo(asker: Asker, [path, body]: Ask, name: string): Promise<void> {
  const answer = await askAs(asker, path, body);
  const { code } = answer.body;
  must(
    answer.status >= 400 && NOT_YOURS.has(code),
    `${path} answered the client ${String(answer.status)} ${String(code)}`,
  );
  must(!answer.text.includes(name), `${path} names the other client`);
}

/** Every read is refused to the client and answered to the teammate. */
async function readsRefused(client: Asker, team: Asker, copy: PrivateCopy): Promise<number> {
  const reads = readsOf(copy.client.id, copy.other.id);
  for (const read of reads) {
    // eslint-disable-next-line no-await-in-loop -- one ask after the other
    await refusedTo(client, read, copy.other.name);
    // eslint-disable-next-line no-await-in-loop -- one ask after the other
    const { status, body } = await askAs(team, ...read);
    must(
      status === 200,
      `${read[0]} answered the teammate ${String(status)} ${String(body['code'])}, so its refusal proves nothing`,
    );
  }
  // The client list answers a client by design, with its own name alone.
  const book = await askAs(client, '/client/list', {});
  must(book.status === 200, `the client list answered ${String(book.status)}`);
  must(book.text.includes(copy.client.id), 'the client list leaves out the client itself');
  must(!book.text.includes(copy.other.id), 'the client list gives the other client');
  return reads.length;
}

/** An answer to either form is taken for the client's own record and refused for the other's. */
async function writesRefused(client: Asker, team: Asker, copy: PrivateCopy, voice: Form) {
  const given = voice.definition.sections.flatMap((_, index) => typedAtFirst(voice, index))[0];
  const site = WEBSITE_V1.questions.find(
    (each) => each.kind === 'short' && each.control.kind === 'default' && each.visibleWhen === null,
  );
  if (given === undefined || site === undefined) throw new Error('no typed question to answer');
  const forms = [
    {
      version: voice.definition.version,
      questionCode: given.question.code,
      value: given.answer,
    },
    {
      form: 'website_onboarding',
      version: WEBSITE_V1.version,
      questionCode: site.code,
      value: { main: 'Made-up words, sent directly', followup: '', note: '' },
    },
  ];
  for (const form of forms) {
    const write = (clientId: string): Ask => [
      '/questionnaire/answer',
      { ...form, clientId, operationId: randomUUID() },
    ];
    // eslint-disable-next-line no-await-in-loop -- one ask after the other
    await refusedTo(client, write(copy.other.id), copy.other.name);
    // eslint-disable-next-line no-await-in-loop -- one ask after the other
    const own = await askAs(client, ...write(copy.client.id));
    must(
      own.status === 200,
      `its own answer was refused (${String(own.status)} ${String(own.body['code'])})`,
    );
    const read = { clientId: copy.other.id, ...('form' in form ? { form: form.form } : {}) };
    // eslint-disable-next-line no-await-in-loop -- one ask after the other
    const { body } = await askAs(team, '/questionnaire/get', read);
    const held = (body['questionnaire'] as { readonly answers?: object } | undefined)?.answers;
    must(
      held !== undefined && Object.keys(held).length === 0,
      "something was written on the other client's form",
    );
  }
  return forms.length;
}

/** The client is refused every page and request that is not its own. */
export async function refusedElsewhere(at: {
  readonly page: Page;
  readonly team: Page;
  readonly copy: PrivateCopy;
  readonly form: Form;
}): Promise<string> {
  const { page, team, copy, form } = at;
  const pages = await pagesRefused(page, copy);
  const open = async (): Promise<unknown> => await page.goto(`${copy.web}${form.address}`);
  const client = { page, like: (await readBy(page, form, open)).request };
  const mate = await readBy(team, form, async () => await openCard(team, copy));
  const teammate = { page: team, like: mate.request };
  const reads = await readsRefused(client, teammate, copy);
  const writes = await writesRefused(client, teammate, copy, form);
  await page.locator(form.ready).waitFor();
  return `the app refused ${String(pages)} pages; the server refused ${String(reads)} reads it answers the teammate, and ${String(writes)} answers to the other client's forms; the client list gave the client's own name alone`;
}
