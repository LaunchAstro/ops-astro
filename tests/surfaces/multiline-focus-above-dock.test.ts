// SPDX-License-Identifier: AGPL-3.0-only
/// <reference lib="dom" />

import { expect, it } from 'vitest';
import { eachBuiltPage, withSignedInApp } from '../visual/app-pages.ts';
import { answerMadeUp } from '../visual/made-up-api.ts';

it('Tab brings the whole incident field above the closed dock', async () => {
  await withSignedInApp(async (app) => {
    await eachBuiltPage(
      {
        ...app,
        widths: [390],
        themes: ['light'],
        pages: ['agency:operations'],
        route: ({ signedIn }) => answerMadeUp(signedIn.context),
      },
      async ({ page, width }) => {
        await page.setViewportSize({ width, height: 844 });
        await page.getByLabel('Found by').focus();
        const field = page.getByLabel('Clients and people affected');
        const rail = page.getByRole('navigation', { name: 'Side panels' });
        const railTop = await rail.evaluate((el) => el.getBoundingClientRect().top);
        // Start with the last line behind the rail and the caret still visible.
        await field.evaluate((el, y) => {
          window.scrollBy(0, el.getBoundingClientRect().bottom - (y + window.innerHeight) / 2);
        }, railTop);
        await page.keyboard.press('Tab');
        expect(await field.evaluate((el) => el === document.activeElement)).toBe(true);
        const box = await field.evaluate((el) => {
          const { top, bottom } = el.getBoundingClientRect();
          return { top, bottom };
        });
        expect(box.top).toBeGreaterThanOrEqual(0);
        expect(box.bottom).toBeLessThanOrEqual(railTop);
      },
    );
  });
}, 60_000);
