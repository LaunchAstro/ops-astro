// SPDX-License-Identifier: AGPL-3.0-only
//
// One form in the client's browser, for the practice run's walk: opening its sections, answering
// them, losing answers on the way, and comparing what the server gives back with what was typed.

import { setTimeout as pause } from 'node:timers/promises';
import type { Locator, Page, Request, Route } from 'playwright';
import {
  VOICE_V5,
  type VoiceDefinition,
} from '../../packages/core-records/src/voice/definition.ts';
import type { VoiceAnswer, VoiceAnswers } from '../../packages/core-records/src/voice/rules.ts';
import { WEBSITE_V1 } from '../../packages/core-records/src/voice/website-definition.ts';
import { answerCard, cardOf } from './questionnaire-form-hands.ts';
import {
  answersOf,
  brandVoicePlan,
  lostAnswers,
  websitePlan,
  type Planned,
} from './questionnaire-made-up-answers.ts';

export interface Walk {
  readonly step: (name: string, page: Page, run: () => Promise<string>) => Promise<void>;
  /** A picture taken part way through a step, kept with that step. */
  readonly picture: (page: Page) => Promise<void>;
}

/** The address every answer is sent to, for a step that comes between. */
export const ANSWER = '**/questionnaire/answer';

export function must(holds: boolean, otherwise: string): void {
  if (!holds) throw new Error(otherwise);
}

export interface Form {
  readonly name: string;
  readonly address: string;
  readonly definition: VoiceDefinition;
  readonly plan: readonly Planned[];
  /** The page of this form that answers; its sections; the open section; back; the submit. */
  readonly ready: string;
  readonly sections: string;
  readonly open: string;
  readonly back: string;
  readonly submit: string;
  readonly submitted: string;
  /** The form's section on the client's card, and the name in the marks inside it. */
  readonly onCard: { readonly section: string; readonly mark: string };
  /** Whether a `questionnaire.get` is this form's. */
  readonly reads: (body: Readonly<Record<string, unknown>>) => boolean;
}

export const formsOf = (clientId: string): { readonly voice: Form; readonly website: Form } => ({
  voice: {
    name: 'brand voice',
    address: `/portal/${clientId}/brand-voice/`,
    definition: VOICE_V5,
    plan: brandVoicePlan(VOICE_V5),
    ready: '[data-screen="brand-voice"][data-voice-mode="answer"]',
    sections: '[data-voice-section]',
    open: '[data-voice-open-section]',
    back: '[data-voice-back] button',
    submit: '[data-voice-submit] button',
    submitted: '[data-voice-submitted]',
    onCard: { section: '[data-brand-voice]', mark: 'brand-voice' },
    reads: (body) => body['form'] === undefined,
  },
  website: {
    name: 'website',
    address: `/portal/${clientId}/website/`,
    definition: WEBSITE_V1,
    plan: websitePlan(),
    ready: '[data-screen="website-onboarding"][data-website-mode="answer"]',
    sections: '[data-website-section]',
    open: '[data-website-open-section]',
    back: '[data-website-back] button',
    submit: '[data-website-submit] button',
    submitted: 'text=/^Submitted on /',
    onCard: { section: '[data-website-answers]', mark: 'website' },
    reads: (body) => body['form'] === 'website_onboarding',
  },
});

export const bodyOf = (request: Request): Readonly<Record<string, unknown>> =>
  (request.postDataJSON() ?? {}) as Readonly<Record<string, unknown>>;

/** What `form`'s read gives the page that `go` opens or opens again. */
export async function readBy(
  page: Page,
  form: Pick<Form, 'reads'>,
  go: () => Promise<unknown>,
): Promise<{ readonly answers: VoiceAnswers; readonly request: Request }> {
  const waiting = page.waitForResponse(
    (response) =>
      response.url().endsWith('/questionnaire/get') &&
      response.ok() &&
      form.reads(bodyOf(response.request())),
  );
  await go();
  const response = await waiting;
  const read = (await response.json()) as {
    readonly questionnaire: { readonly answers: VoiceAnswers };
  };
  return { answers: read.questionnaire.answers, request: response.request() };
}

/** Open one section from the form's first page, by its place. */
export async function openSection(page: Page, form: Form, index: number): Promise<void> {
  await page
    .locator(form.sections)
    .nth(index)
    .getByRole('button', { name: /^(?:Start|Continue)$/u })
    .click();
  await page.locator(form.open).waitFor();
}

/** Back to the form's first page, which waits for every answer to be sent. */
export async function closeSection(page: Page, form: Form): Promise<void> {
  await page.locator(form.back).click();
  await page.locator(form.sections).first().waitFor();
}

export const boxOf = (page: Page, code: string): Locator =>
  cardOf(page, code).locator('[data-voice-control]').locator('input, textarea').first();

export const failureOf = (page: Page, code: string): Locator =>
  cardOf(page, code).locator('[data-save="failed"]');

/** A section's plain typed questions that show before anything is answered. */
export const typedAtFirst = (form: Form, section: number): readonly Planned[] =>
  form.plan.filter(
    ({ section: at, question }) =>
      at === section &&
      question.control.kind === 'default' &&
      (question.kind === 'short' || question.kind === 'line') &&
      question.visibleWhen === null,
  );

/** The first section with two plain typed questions to lose. */
export const sectionToLose = (form: Form): number =>
  form.definition.sections.findIndex((_, index) => typedAtFirst(form, index).length >= 2);

/** Try again on each question still marked not saved, until none is. */
async function savedByRetry(page: Page, lost: readonly Planned[]): Promise<void> {
  for (const { question } of lost) {
    const failure = failureOf(page, question.code);
    const again = failure.getByRole('button', { name: 'Try again' });
    // One press saves the website form's whole queue, so the second may be saved already, or
    // go as it is pressed: what counts is that its mark goes.
    // eslint-disable-next-line no-await-in-loop -- one question after the other
    if ((await failure.count()) > 0) await again.click({ timeout: 3_000 }).catch(() => null);
    // eslint-disable-next-line no-await-in-loop -- one question after the other
    await failure.waitFor({ state: 'detached' });
  }
}

/**
 * Lose the answers to two typed questions: the first is saved and its reply never comes back, the
 * second never arrives. The words stay on the page, stay through a reload, and are saved by Try
 * again.
 */
export async function loseAnswers(
  page: Page,
  form: Form,
  section: number,
  walk: Walk,
): Promise<string> {
  const [kept, never] = typedAtFirst(form, section);
  if (kept === undefined || never === undefined) throw new Error('no two typed questions to lose');
  const lost = [kept, never];
  let saved = 0;
  const cut = async (route: Route): Promise<void> => {
    const code = bodyOf(route.request())['questionCode'];
    if (code === kept.question.code && (await route.fetch()).ok()) saved += 1;
    if (lost.some((each) => each.question.code === code)) await route.abort();
    else await route.fallback();
  };
  await page.route(ANSWER, cut);
  const answers = answersOf(form.plan);
  const held = async (when: string): Promise<void> => {
    for (const { question, answer } of lost) {
      // eslint-disable-next-line no-await-in-loop -- one question after the other
      await failureOf(page, question.code).waitFor();
      // eslint-disable-next-line no-await-in-loop -- one question after the other
      const words = await boxOf(page, question.code).inputValue();
      must(words === answer.main, `${question.code} lost its typed words ${when}`);
    }
  };
  for (const each of lost) {
    // eslint-disable-next-line no-await-in-loop -- one question after the other
    await answerCard(page, form.definition, answers, each);
  }
  await held('when the answer was lost');
  must(saved > 0, `${kept.question.code} was not saved before its reply was lost`);
  await walk.picture(page);
  await readBy(page, form, async () => await page.reload());
  await page.locator(form.ready).waitFor();
  await openSection(page, form, section);
  await held('at a reload');
  await page.unroute(ANSWER, cut);
  await savedByRetry(page, lost);
  return `${kept.question.code} was saved but its reply was lost, ${never.question.code} never arrived; both kept their words, through a reload too, and Try again saved both`;
}

/** Answer every planned question of the form, section by section. */
export async function answerForm(page: Page, form: Form): Promise<void> {
  const answers: Record<string, VoiceAnswer> = {};
  for (const [index] of form.definition.sections.entries()) {
    const mine = form.plan.filter((each) => each.section === index);
    if (mine.length === 0) continue;
    // eslint-disable-next-line no-await-in-loop -- a person answers in order
    await openSection(page, form, index);
    for (const each of mine) {
      try {
        // eslint-disable-next-line no-await-in-loop -- a person answers in order
        await answerCard(page, form.definition, answers, each);
      } catch (error) {
        throw new Error(`${each.question.code} could not be answered: ${String(error)}`, {
          cause: error,
        });
      }
      // A pause between questions, so their saves do not all go at once.
      // eslint-disable-next-line no-await-in-loop -- a person answers in order
      await pause(120);
      answers[each.question.code] = each.answer;
    }
    // eslint-disable-next-line no-await-in-loop -- a person answers in order
    await closeSection(page, form);
  }
}

/** Reload the form and compare every answer the server gives with what was typed. */
export async function keptAfterReload(page: Page, form: Form): Promise<string> {
  const { answers } = await readBy(page, form, async () => await page.reload());
  await page.locator(form.ready).waitFor();
  const lost = lostAnswers(form.plan, answers);
  must(lost.length === 0, `lost or changed after a reload: ${lost.join(', ')}`);
  return `${String(form.plan.length)} answers came back word for word after a reload`;
}

export async function submit(page: Page, form: Form): Promise<string> {
  await page.locator(form.submit).click();
  await page.locator(form.submitted).waitFor();
  return (await page.locator(form.submitted).innerText()).trim();
}
