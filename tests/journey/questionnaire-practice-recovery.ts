// SPDX-License-Identifier: AGPL-3.0-only
//
// Two ways back that the practice run's client takes (`questionnaire-practice-run.ts`), each
// judged by the real server. An answer the server refused is kept on the page, and Try again
// sends it as a new save: the server keeps a refusal under the send's id, so the first id would
// only be refused again (#3778). A choice about AI whose reply was lost is sent again under its
// first id, so the server keeps one request and not two (#2986).

import type { Page, Response, Route } from 'playwright';
import {
  ANSWER,
  bodyOf,
  boxOf,
  failureOf,
  must,
  typedAtFirst,
  type Form,
} from './questionnaire-practice-form.ts';
import { wordsFor, type Planned } from './questionnaire-made-up-answers.ts';

/** A section's first question answered in plain words, and other words for the client to type. */
export function toRefuse(
  form: Form,
  section: number,
): { readonly asked: Planned; readonly words: string } {
  const asked = typedAtFirst(form, section).find(
    ({ question, answer }) => answer.main === wordsFor(question.code),
  );
  if (asked === undefined) throw new Error('no typed question to refuse');
  return { asked, words: `${wordsFor(asked.question.code)}, typed again` };
}

/** What `act` makes the page send for one question, once the server has answered it. */
async function answeredTo(
  page: Page,
  code: string,
  act: () => Promise<unknown>,
): Promise<Response> {
  const [response] = await Promise.all([
    page.waitForResponse(
      (each) =>
        each.url().endsWith('/questionnaire/answer') &&
        bodyOf(each.request())['questionCode'] === code,
    ),
    act(),
  ]);
  return response;
}

/**
 * The client types an answer in the open section and the server refuses it: its first send names
 * a version of the form that was never released. The words stay, and Try again saves them.
 */
export async function savedAfterRefusal(page: Page, form: Form, section: number): Promise<string> {
  const { asked, words } = toRefuse(form, section);
  const { code } = asked.question;
  const sent: unknown[] = [];
  const spoil = async (route: Route): Promise<void> => {
    const body = bodyOf(route.request());
    if (body['questionCode'] !== code) return await route.fallback();
    sent.push(body['operationId']);
    if (sent.length > 1) return await route.fallback();
    await route.fallback({ postData: JSON.stringify({ ...body, version: 'never-released' }) });
  };
  await page.route(ANSWER, spoil);
  const refused = await answeredTo(page, code, async () => await boxOf(page, code).fill(words));
  const said = (await refused.json()) as Readonly<Record<string, unknown>>;
  must(
    said['code'] === 'VOICE_ANSWER_REFUSED',
    `the spoiled answer was answered ${String(refused.status())} ${String(said['code'])}`,
  );
  const failure = failureOf(page, code);
  await failure.waitFor();
  must((await boxOf(page, code).inputValue()) === words, `${code} lost its words when refused`);
  const saved = await answeredTo(
    page,
    code,
    async () => await failure.getByRole('button', { name: 'Try again' }).click(),
  );
  must(saved.ok(), `Try again was answered ${String(saved.status())}`);
  await failure.waitFor({ state: 'detached' });
  await page.unroute(ANSWER, spoil);
  must(sent.length === 2 && sent[0] !== sent[1], 'Try again was not one new save');
  return `the server refused ${code}, its words stayed on the page, and Try again saved them`;
}

const CHOICE = '**/client/set_ai_permission';

/**
 * The client turns AI use on from the questionnaire's first page. The server takes the choice,
 * its reply never comes back, and Retry sends the same choice again. Nobody has assessed an AI
 * service in the made-up business, so the server writes the request down and leaves AI use off.
 */
export async function choiceKept(page: Page): Promise<string> {
  const card = page.locator('[data-ai-permission]');
  const toggle = card.getByRole('switch');
  const requests = card.locator('li');
  const sent: unknown[] = [];
  let taken = '';
  const cut = async (route: Route): Promise<void> => {
    sent.push(bodyOf(route.request())['operationId']);
    if (sent.length > 1) return await route.fallback();
    const answer = (await (await route.fetch()).json()) as Readonly<Record<string, unknown>>;
    taken = String(answer['code']);
    await route.abort();
  };
  await toggle.waitFor();
  must((await requests.count()) === 0, 'the client has asked about AI before');
  await page.route(CHOICE, cut);
  await toggle.click();
  const again = card.getByRole('button', { name: 'Retry saving choice' });
  await again.waitFor();
  must(taken === 'PROVIDER_NOT_ASSESSED', `the server answered the choice ${taken}`);
  must(await toggle.isDisabled(), 'the switch took another choice while one was unanswered');
  await again.click();
  await requests.first().waitFor({ state: 'attached' });
  await page.unroute(CHOICE, cut);
  must(sent.length === 2 && sent[0] === sent[1], 'Retry did not send the same choice again');
  const kept = await requests.allTextContents();
  must(kept.length === 1, `the server kept ${String(kept.length)} requests, not one`);
  must(await toggle.isEnabled(), 'the switch stayed held after its answer came');
  return `the reply was lost, Retry sent the same choice, and the server kept one request: ${kept.join('')}`;
}
