// SPDX-License-Identifier: AGPL-3.0-only
/// <reference lib="dom" />

import { expect, it } from 'vitest';
import { withSignedInApp } from '../visual/app-pages.ts';
import { settled } from '../visual/boot.ts';
import { load, openSide } from '../visual/capture.ts';
import { NATHAN } from '../visual/made-up-access.ts';
import { answerMadeUp, TASKS } from '../visual/made-up-api.ts';

it('keeps service labels visible and keyboard focus clear after selecting a chip', async () => {
  await withSignedInApp(async ({ browser, packet, app, session }) => {
    const side = await openSide(browser, packet, 1480, { app, session });
    try {
      await answerMadeUp(side.context);
      await side.context.route('**/api/b/**/task/board', async (route) => {
        await route.fulfill({
          json: {
            ok: true,
            tasks: TASKS.map((task) => Object.assign({}, task, { category: null })),
            viewer: NATHAN.personId,
            withheld: 0,
            owed: 0,
            changedAt: null,
          },
        });
      });
      const page = await load(side, packet, new URL('/tasks/', app).href);
      await page.locator('.cbd__preset--cat').nth(8).waitFor();
      await settled(page);
      const labels = await page.locator('.cbd__preset--cat .cbd__presetw').evaluateAll((spans) =>
        spans.map((span) => ({
          name: span.textContent,
          width: span.getBoundingClientRect().width,
        })),
      );
      expect(labels).toHaveLength(9);
      for (const label of labels) expect(label.width, String(label.name)).toBeGreaterThan(0);
      expect(await page.locator('.cbd__filters').getAttribute('data-tier')).not.toBe('icons');
      const chip = page.locator('[data-preset="cat-seo"]');
      await chip.focus();
      await settled(page);
      const focusRing = await chip.evaluate((el) => getComputedStyle(el).boxShadow);
      await page.keyboard.press('Space');
      await settled(page);
      expect(await chip.getAttribute('aria-pressed')).toBe('true');
      expect(await chip.evaluate((el) => el.matches(':focus-visible'))).toBe(true);
      expect(await chip.evaluate((el) => getComputedStyle(el).boxShadow)).toContain(focusRing);
    } finally {
      await side.context.close();
    }
  });
}, 60_000);
