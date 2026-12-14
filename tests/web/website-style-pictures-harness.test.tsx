// SPDX-License-Identifier: AGPL-3.0-only
/* oxlint-disable no-await-in-loop, max-lines-per-function -- keep the width/theme states and context cleanup in one capture walk */
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { WEBSITE_V1 } from '../../packages/core-records/src/voice/website-definition.ts';
import { eachBuiltPage } from '../visual/app-pages.ts';
import { withSignedInApp } from '../visual/signed-in-app.ts';
import { answerMadeUp } from '../visual/made-up-api.ts';
import { HARBOUR } from '../visual/made-up-access.ts';

const styles = ['bold-energetic', 'earthy-natural', 'premium-refined'];
const styleQuestion = WEBSITE_V1.questions.find(
  (question) => question.sourceId === 'w-look-style',
)!;
const section = WEBSITE_V1.sections.find((item) =>
  item.questionCodes.includes(styleQuestion.code),
)!;

it('shows approved pictures and failed-image text on the website route at every width and theme', async () => {
  await withSignedInApp(async (app) => {
    await eachBuiltPage(
      {
        ...app,
        widths: [1480, 900, 390],
        themes: ['light', 'dark'],
        pages: ['portal:website'],
        route: async ({ signedIn }) => {
          await answerMadeUp(signedIn.context);
          await signedIn.context.route('**/api/b/**/questionnaire/get', (route) =>
            route.fulfill({
              status: 200,
              json: {
                ok: true,
                questionnaire: {
                  clientId: HARBOUR.clientId,
                  form: 'website_onboarding',
                  version: WEBSITE_V1.version,
                  archived: false,
                  answers: {},
                  offers: {},
                  submissions: [],
                },
              },
            }),
          );
        },
      },
      async ({ page, width, theme }) => {
        const capture = process.env['WEBSITE_CAPTURE_DIR'];
        for (const state of ['loaded', 'failed']) {
          const requested: string[] = [];
          if (state === 'failed') {
            await page.context().route('**/website-styles/*.jpg', async (route) => {
              requested.push(new URL(route.request().url()).pathname);
              await route.abort();
            });
            await page.reload();
          }
          await page.click(`[data-website-section="${section.id}"] button`);
          for (const style of styles) {
            const figure = page.locator(`[data-website-style="${style}"]`);
            await figure.scrollIntoViewIfNeeded();
            if (state === 'loaded') {
              const image = figure.locator('img');
              await expect
                .poll(() =>
                  image.evaluate(
                    (element) =>
                      element instanceof HTMLImageElement &&
                      element.complete &&
                      element.naturalWidth === 640,
                  ),
                )
                .toBe(true);
            } else {
              await expect.poll(() => figure.locator('[role="img"]').count()).toBe(1);
            }
          }
          expect(await page.locator('[data-website-style]').count()).toBe(5);
          expect(await page.locator('[data-website-style] img').count()).toBe(
            state === 'loaded' ? 3 : 0,
          );
          expect(await page.locator('[data-website-style] [role="img"]').count()).toBe(
            state === 'loaded' ? 2 : 5,
          );
          for (const option of styleQuestion.options) {
            const figure = page
              .locator('[data-website-style]')
              .filter({ hasText: `View ${option.text.toLowerCase()} example` });
            expect(await figure.getByRole('img', { name: option.text, exact: true }).count()).toBe(
              1,
            );
          }
          if (state === 'failed')
            expect(requested.toSorted()).toEqual(
              styles.map((style) => `/website-styles/${style}.jpg`).toSorted(),
            );
          expect(
            await page.evaluate(
              () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
            ),
          ).toBe(0);
          expect(await page.locator('[data-screen="website-onboarding"] [style]').count()).toBe(0);
          if (capture !== undefined) {
            mkdirSync(capture, { recursive: true });
            await page.screenshot({
              path: join(capture, `${String(width)}-${theme}-${state}.png`),
              fullPage: true,
            });
          }
        }
      },
    );
  });
}, 180_000);
