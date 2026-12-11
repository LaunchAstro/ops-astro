// SPDX-License-Identifier: AGPL-3.0-only
/// <reference lib="dom" />

import { expect, it } from 'vitest';
import { withSignedInApp } from '../visual/app-pages.ts';
import { settled } from '../visual/boot.ts';
import { load, openSide } from '../visual/capture.ts';
import { answerMadeUp, TASKS } from '../visual/made-up-api.ts';

it.each(['light', 'dark'] as const)(
  'keeps keyboard focus and the selected outline when Review filters tasks in %s',
  async (colorScheme) => {
    await withSignedInApp(async ({ browser, packet, app, session }) => {
      const side = await openSide(browser, packet, 1480, { app, session, colorScheme });
      try {
        await answerMadeUp(side.context);
        const page = await load(side, packet, new URL('/tasks/', app).href);
        const rows = page.locator('tbody tr[data-row]');
        await rows.first().waitFor();
        expect(await rows.count()).toBe(TASKS.length);
        const review = page.locator('.cbd__mode[data-mode="review"]');
        await review.focus();
        await settled(page);
        expect(await review.evaluate((el) => el.matches(':focus-visible'))).toBe(true);
        const focusRing = await review.evaluate((el) => getComputedStyle(el).boxShadow);
        expect(focusRing).not.toBe('none');

        await page.keyboard.press('Space');
        await settled(page);
        expect(await review.getAttribute('aria-pressed')).toBe('true');
        expect(await review.evaluate((el) => el.matches(':focus-visible'))).toBe(true);
        await page.locator('[data-review-overview]').waitFor();
        expect(await rows.count()).toBe(0);
        expect(await page.locator('[data-review-overview] .rec__title').allTextContents()).toEqual(
          TASKS.filter((task) => task.awaitingDecision).map((task) => task.title),
        );
        const selectedShadow = await review.evaluate((el) => getComputedStyle(el).boxShadow);
        expect(selectedShadow).toContain('inset');
        expect(selectedShadow).toContain(focusRing);

        await page.keyboard.press('Space');
        await settled(page);
        expect(await review.getAttribute('aria-pressed')).toBe('false');
        expect(await rows.count()).toBe(TASKS.length);
        expect(await review.evaluate((el) => el.matches(':focus-visible'))).toBe(true);
        expect(await review.evaluate((el) => getComputedStyle(el).boxShadow)).toBe(focusRing);
      } finally {
        await side.context.close();
      }
    });
  },
  60_000,
);
