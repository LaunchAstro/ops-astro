// SPDX-License-Identifier: AGPL-3.0-only
/// <reference lib="dom" />

import type { Locator } from 'playwright';
import { expect, it } from 'vitest';
import { TASK_CATEGORIES } from '../../packages/core-wire/src/index.ts';
import { withSignedInApp } from '../visual/app-pages.ts';
import { settled } from '../visual/boot.ts';
import { load, openSide } from '../visual/capture.ts';
import { answerMadeUp } from '../visual/made-up-api.ts';

async function checkCategoryLabels(menu: Locator) {
  const categories = menu.locator('button[data-add^="category:"]');
  const labels = await categories.evaluateAll((buttons) =>
    buttons.map((button) => {
      const text = document.createRange();
      text.selectNodeContents(button);
      return {
        name: button.textContent,
        count: button.dataset['count'],
        visible: button.checkVisibility({ visibilityProperty: true, opacityProperty: true }),
        width: text.getBoundingClientRect().width,
        clipped: button.scrollWidth > button.clientWidth,
      };
    }),
  );
  expect(labels).toHaveLength(9);
  expect(labels.map((label) => label.name)).toEqual(TASK_CATEGORIES.list().map((one) => one.label));
  for (const label of labels) {
    expect(label.count, label.name).toBe('0');
    expect(label.visible, label.name).toBe(true);
    expect(label.width, label.name).toBeGreaterThan(0);
    expect(label.clipped, label.name).toBe(false);
  }
}

it('shows all nine Category labels in Filters and keeps keyboard focus visible after selection', async () => {
  await withSignedInApp(async ({ browser, packet, app, session }) => {
    const side = await openSide(browser, packet, 1480, { app, session });
    try {
      await answerMadeUp(side.context);
      const page = await load(side, packet, new URL('/tasks/', app).href);
      const board = page.locator('[data-board]');
      await board.locator('tr[data-row]').first().waitFor();
      const funnel = page.locator('[data-funnel]');
      await funnel.press('Enter');
      const menu = page.getByRole('group', { name: 'Filters' });
      const search = menu.getByRole('textbox', { name: 'Find a filter by name' });
      expect(await search.evaluate((el) => el === document.activeElement)).toBe(true);
      await menu.getByRole('button', { name: 'Show all filters' }).press('Enter');
      await settled(page);
      expect(await board.locator('[data-preset^="cat-"]').count()).toBe(0);
      expect(await board.locator('.cbd__filters').getAttribute('data-tier')).toBe('words');
      await checkCategoryLabels(menu);

      await search.fill('SEO');
      await page.keyboard.press('Tab');
      await settled(page);
      const seo = menu.getByRole('button', { name: 'SEO', exact: true });
      expect(await seo.getAttribute('aria-pressed')).toBe('false');
      expect(await seo.evaluate((el) => el.matches(':focus-visible'))).toBe(true);
      const focusRing = await seo.evaluate((el) => getComputedStyle(el).boxShadow);
      expect(focusRing).not.toBe('none');
      await page.keyboard.press('Space');
      await settled(page);
      expect(await seo.getAttribute('aria-pressed')).toBe('true');
      expect(await seo.evaluate((el) => el.matches(':focus-visible'))).toBe(true);
      expect(await seo.evaluate((el) => getComputedStyle(el).boxShadow)).toContain(focusRing);
      await page.keyboard.press('Escape');
      expect(await funnel.getAttribute('aria-expanded')).toBe('false');
      expect(await funnel.evaluate((el) => el.matches(':focus-visible'))).toBe(true);
    } finally {
      await side.context.close();
    }
  });
}, 60_000);
