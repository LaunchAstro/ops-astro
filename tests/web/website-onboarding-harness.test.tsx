// SPDX-License-Identifier: AGPL-3.0-only
/* oxlint-disable no-await-in-loop -- one viewport, theme and open section at a time */
//
// The real portal route on the pinned width/theme harness, with made-up website answers.
// Captures persist when WEBSITE_CAPTURE_DIR is supplied; a missing browser fails this proof.

import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Page } from 'playwright';
import { expect, it } from 'vitest';
import { matchRoute } from '../../apps/web/src/routes.ts';
import { WEBSITE_V1 } from '../../packages/core-records/src/voice/website-definition.ts';
import { eachBuiltPage, withSignedInApp } from '../visual/app-pages.ts';
import { HARBOUR } from '../visual/made-up-access.ts';

const style = WEBSITE_V1.questions.find((question) => question.sourceId === 'w-look-style')!;

async function checkPreview(shown: Page, label: string): Promise<void> {
  const screen = shown.locator('[data-screen="website-onboarding"]');
  expect(await screen.locator(':is(input,textarea,select):enabled').count(), label).toBe(0);
  expect(
    await shown.locator('[data-website-question] [role="combobox"][aria-disabled="false"]').count(),
  ).toBe(0);
  expect(
    await shown.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    ),
    `${label} scrolls sideways`,
  ).toBe(0);
  expect(await screen.locator('[style]').count(), 'shared kit only').toBe(0);
}

it('captures the website preview and every section at 1480, 900, 390 and 320 in light and dark', async () => {
  const widths = [1480, 900, 390, 320];
  const address = `/portal/${HARBOUR.clientId}/website/`;
  expect(matchRoute(address)?.id, 'the website has its real portal route').toBe('portal:website');
  const scratch =
    process.env['WEBSITE_CAPTURE_DIR'] ?? mkdtempSync(join(tmpdir(), 'website-captures-'));
  mkdirSync(scratch, { recursive: true });
  try {
    await withSignedInApp((app) =>
      eachBuiltPage(
        { ...app, widths, themes: ['light', 'dark'], pages: ['portal:website'] },
        async ({ page: shown, width, theme, address: loaded }) => {
          expect(loaded).toBe(address);
          const prefix = `${String(width)}-${theme}`;
          await shown.waitForSelector('[data-website-mode="preview"]');
          expect(await shown.locator('[data-website-section]').count(), prefix).toBe(11);
          await shown.screenshot({ path: join(scratch, `${prefix}-overview.png`), fullPage: true });
          await shown.click('[data-website-section] button');
          for (const [index, section] of WEBSITE_V1.sections.entries()) {
            await shown.waitForSelector(`[data-website-open-section="${section.id}"]`);
            await checkPreview(shown, `${prefix} ${section.title}`);
            if (section.questionCodes.includes(style.code))
              expect(await shown.locator('[data-website-style]').count()).toBe(5);
            if (section.id === 'assets') {
              const logo = shown.locator('[data-website-file="w-link-logo"] a');
              const url = 'https://harbour.sharepoint.com/website/logo';
              expect(await logo.textContent()).toBe(url);
              expect(await logo.getAttribute('href')).toBe(url);
              const inside = await logo.evaluate((link) => {
                const row = link.closest('li')!.getBoundingClientRect();
                const box = link.getBoundingClientRect();
                return box.width > 0 && box.left >= row.left && box.right <= row.right;
              });
              expect(inside, `${prefix} logo link fits its list item`).toBe(true);
            }
            await shown.screenshot({
              path: join(scratch, `${prefix}-${section.id}.png`),
              fullPage: true,
            });
            if (index + 1 < WEBSITE_V1.sections.length)
              await shown.click('[data-website-next] button');
          }
        },
      ),
    );
  } finally {
    if (process.env['WEBSITE_CAPTURE_DIR'] === undefined)
      rmSync(scratch, { recursive: true, force: true });
  }
}, 600_000);
