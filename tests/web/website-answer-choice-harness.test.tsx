// SPDX-License-Identifier: AGPL-3.0-only
//
// The choice between a waiting website answer and somebody else's newer one (#3356), in the real
// portal route in a browser, at desktop and phone width: it fits its page, uses the shared kit
// only, and each button does what it says. Captures persist when WEBSITE_CAPTURE_DIR is supplied.

import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from 'playwright';
import { expect, it } from 'vitest';
import type { VoiceAnswer } from '../../packages/core-records/src/voice/rules.ts';
import { WEBSITE_V1 } from '../../packages/core-records/src/voice/website-definition.ts';
import { answer, eachBuiltPage, withSignedInApp, type Sides } from '../visual/app-pages.ts';
import { answerMadeUp } from '../visual/made-up-api.ts';
import { HARBOUR_WEBSITE } from '../visual/made-up-client-record.ts';

const codeOf = (source: string): string =>
  WEBSITE_V1.questions.find((question) => question.sourceId === source)!.code;
const PHONE = codeOf('w-facts-phone');
const MONDAY = codeOf('w-facts-hours-mon');
const said = (main: VoiceAnswer['main']): VoiceAnswer => ({ main, followup: '', note: '' });
const boxOf = (code: string) => `[data-question="${code}"] input`;
const GRANTS = { ok: true, grants: [{ collection: 'questionnaire', action: 'write' }] };

/** The made-up questionnaire as a client may answer it, begun afresh for each width and theme. */
function questionnaire() {
  const { answers } = HARBOUR_WEBSITE.questionnaire;
  const state = { answers, saved: [] as string[] };
  const route = async (sides: Sides): Promise<void> => {
    state.answers = answers;
    state.saved = [];
    const { context } = sides.signedIn;
    await answerMadeUp(context);
    await answer(sides.signedIn, { 'session/capabilities': GRANTS });
    await context.route('**/api/**/questionnaire/get', (asked) =>
      asked.fulfill({
        json: {
          ...HARBOUR_WEBSITE,
          questionnaire: { ...HARBOUR_WEBSITE.questionnaire, answers: state.answers },
        },
      }),
    );
    await context.route('**/api/**/questionnaire/answer', async (sent) => {
      const { questionCode, value } = sent.request().postDataJSON() as {
        readonly questionCode: string;
        readonly value: VoiceAnswer;
      };
      state.saved.push(questionCode);
      state.answers = { ...state.answers, [questionCode]: value };
      await sent.fulfill({ json: { ok: true, detail: {} } });
    });
  };
  return { state, route };
}

/** Types in both questions while a colleague answers them, then reads again as the tab does. */
async function meet(page: Page, state: ReturnType<typeof questionnaire>['state']): Promise<void> {
  await page.click('[data-website-section="facts"] button');
  await page.fill(boxOf(PHONE), '07 5555 0101');
  await page.fill(boxOf(MONDAY), '8am');
  state.answers = {
    ...state.answers,
    [PHONE]: said('07 5555 0202'),
    [MONDAY]: said(['Opens: 9am\nCloses: 12pm', 'Opens: 1pm\nCloses: 4pm']),
  };
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await page.waitForSelector(`[data-website-changed="${PHONE}"]`);
  await page.waitForSelector(`[data-website-changed="${MONDAY}"]`);
}

it('shows both answers and does what each button says, at desktop and phone width', async () => {
  const { state, route } = questionnaire();
  await withSignedInApp((app) =>
    eachBuiltPage(
      { ...app, widths: [1480, 390], themes: ['light', 'dark'], pages: ['portal:website'], route },
      async ({ page, width, theme }) => {
        const label = `${String(width)}-${theme}`;
        const shoot = async (name: string): Promise<void> => {
          const dir = process.env['WEBSITE_CAPTURE_DIR'];
          if (dir === undefined) return;
          mkdirSync(dir, { recursive: true });
          await page.screenshot({ path: join(dir, `${label}-${name}.png`), fullPage: true });
        };
        await meet(page, state);
        expect(await page.inputValue(boxOf(PHONE)), label).toBe('07 5555 0101');
        const sideways = await page.evaluate(
          () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
        );
        expect(sideways, `${label} scrolls sideways`).toBe(0);
        expect(await page.locator('[data-website-changed] [style]').count()).toBe(0);
        await shoot('choice');
        await page.click('[data-website-back] button');
        await page.waitForSelector('[data-website-undecided]');
        expect(state.saved, `${label} sent an answer unasked`).toEqual([]);
        await shoot('overview');
        await page.click('[data-website-section="facts"] button');
        await page.click(`[data-website-changed="${PHONE}"] [data-website-keep] button`);
        await page.click(`[data-website-changed="${MONDAY}"] [data-website-take] button`);
        await expect.poll(() => state.saved).toEqual([PHONE]);
        await expect.poll(() => page.locator('[data-website-changed]').count()).toBe(0);
        expect(await page.inputValue(boxOf(PHONE))).toBe('07 5555 0101');
        expect(await page.locator(boxOf(MONDAY)).first().inputValue()).toBe('9am');
      },
    ),
  );
}, 180_000);
