// SPDX-License-Identifier: AGPL-3.0-only
/* oxlint-disable max-depth, max-lines-per-function -- the width/theme/section walk keeps context cleanup beside each capture */
/* oxlint-disable no-await-in-loop -- one viewport, theme and open section at a time */
//
// The real portal route on the pinned width/theme harness, with made-up website answers.
// Captures persist when WEBSITE_CAPTURE_DIR is supplied; a missing browser fails this proof.

import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { matchRoute } from '../../apps/web/src/routes.ts';
import { WEBSITE_V1 } from '../../packages/core-records/src/voice/website-definition.ts';
import { launchChromium } from '../support/chromium.ts';
import { madeUpSession, serveApp } from '../visual/app-pages.ts';
import { load, openSide } from '../visual/capture.ts';
import { answerMadeUp } from '../visual/made-up-api.ts';
import { HARBOUR } from '../visual/made-up-access.ts';
import { fetchAssets, MODE, readAssets, readPacket } from '../visual/packet.ts';

const ENTRY = new URL('../visual/client-grant-entry.tsx', import.meta.url).pathname;
const q = (source: string) => WEBSITE_V1.questions.find((item) => item.sourceId === source)!;
const said = (main: string | readonly string[]) => ({ main, followup: '', note: '' });
const rich = {
  [q('w-facts-days').code]: said(
    q('w-facts-days')
      .options.filter((o) => ['Monday', 'Tuesday'].includes(o.text))
      .map((o) => o.code),
  ),
  [q('w-facts-hours-mon').code]: said(['Opens: 8:30am\nCloses: 12pm', 'Opens: 1pm\nCloses: 5pm']),
  [q('w-facts-hours-tue').code]: said(['Opens: 9am\nCloses: 4pm']),
  [q('w-link-logo').code]: said('https://harbour.sharepoint.com/website/logo'),
  [q('w-look-style').code]: said(q('w-look-style').options[0]!.code),
};

it('captures the website preview and every section at 1480, 900 and 390 in light and dark', async () => {
  const address = `/portal/${HARBOUR.clientId}/website/`;
  expect(matchRoute(address)?.id, 'the website has its real portal route').toBe('portal:website');
  const scratch =
    process.env['WEBSITE_CAPTURE_DIR'] ?? mkdtempSync(join(tmpdir(), 'website-captures-'));
  mkdirSync(scratch, { recursive: true });
  const packet = readPacket();
  await fetchAssets(readAssets(), packet);
  const browser = await launchChromium(MODE);
  const { app, close } = await serveApp();
  try {
    const session = madeUpSession(app, scratch);
    for (const width of [1480, 900, 390])
      for (const theme of ['light', 'dark'] as const) {
        const side = await openSide(browser, packet, width, { app, session, colorScheme: theme });
        try {
          await answerMadeUp(side.context);
          await side.context.route('**/api/b/**/questionnaire/get', async (route) => {
            await route.fulfill({
              status: 200,
              json: {
                ok: true,
                questionnaire: {
                  clientId: HARBOUR.clientId,
                  form: 'website_onboarding',
                  version: WEBSITE_V1.version,
                  archived: false,
                  answers: rich,
                  offers: {},
                  submissions: [],
                },
              },
            });
          });
          await side.context.route(/\/portal\/[^/]+\//u, async (route) => {
            if (route.request().resourceType() !== 'document') return await route.fallback();
            const response = await route.fetch();
            return await route.fulfill({
              response,
              body: (await response.text()).replace('/src/main.tsx', `/@fs${ENTRY}`),
            });
          });
          const shown = await load(side, packet, new URL(address, app).href);
          const prefix = `${String(width)}-${theme}`;
          await shown.waitForSelector('[data-website-mode="preview"]');
          expect(await shown.locator('[data-website-section]').count(), prefix).toBe(11);
          await shown.screenshot({ path: join(scratch, `${prefix}-overview.png`), fullPage: true });
          await shown.click('[data-website-section] button');
          for (const [index, section] of WEBSITE_V1.sections.entries()) {
            await shown.waitForSelector(`[data-website-open-section="${section.id}"]`);
            expect(
              await shown
                .locator('[data-screen="website-onboarding"] :is(input,textarea,select):enabled')
                .count(),
              `${prefix} ${section.title}`,
            ).toBe(0);
            expect(
              await shown
                .locator('[data-website-question] [role="combobox"][aria-disabled="false"]')
                .count(),
            ).toBe(0);
            expect(
              await shown.evaluate(
                () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
              ),
              `${prefix} ${section.title} scrolls sideways`,
            ).toBe(0);
            expect(
              await shown.locator('[data-screen="website-onboarding"] [style]').count(),
              'shared kit only',
            ).toBe(0);
            if (section.questionCodes.includes(q('w-look-style').code))
              expect(await shown.locator('[data-website-style]').count()).toBe(5);
            await shown.screenshot({
              path: join(scratch, `${prefix}-${section.id}.png`),
              fullPage: true,
            });
            if (index + 1 < WEBSITE_V1.sections.length)
              await shown.click('[data-website-next] button');
          }
        } finally {
          await side.context.close();
        }
      }
  } finally {
    await browser.close();
    await close();
    if (process.env['WEBSITE_CAPTURE_DIR'] === undefined)
      rmSync(scratch, { recursive: true, force: true });
  }
}, 600_000);
