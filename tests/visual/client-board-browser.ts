// SPDX-License-Identifier: AGPL-3.0-only
/// <reference lib="dom" />
// Ticket #2932: the real route with made-up answers and the pinned renderer.
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import type { Page } from 'playwright';
import { eachBuiltPage, withSignedInApp } from './app-pages.ts';
import { answerMadeUp } from './made-up-api.ts';

const out = process.argv[2];
if (out === undefined) throw new Error('Supply an evidence directory.');
mkdirSync(out, { recursive: true });
const proof = await withSignedInApp(
  async (app) =>
    await eachBuiltPage(
      {
        ...app,
        widths: [1480, 390],
        themes: ['light', 'dark'],
        pages: ['agency:clients'],
        route: async ({ signedIn }) => {
          await answerMadeUp(signedIn.context);
        },
      },
      async ({ page, width, theme }) => {
        const errors: string[] = [];
        page.on('pageerror', (error) => {
          errors.push(error.message);
        });
        const name = page.locator('.clientboard__name').first();
        await name.waitFor({ state: 'visible' });
        const box = await name.boundingBox();
        assert.ok(
          box !== null && box.width > 0 && box.x >= 0 && box.x < width,
          'The client name must remain visible, including at 390.',
        );
        const overflow = await page.evaluate(
          () => document.documentElement.scrollWidth > innerWidth,
        );
        assert.equal(overflow, false, 'The table scrolls inside its frame, never the page.');
        await page.screenshot({ path: `${out}/${width}-${theme}.png`, animations: 'disabled' });
        await searchAndClear(page, `${width}-${theme}`);
        assert.deepEqual(errors, []);
        return {
          width,
          theme,
          nameVisible: true,
          pageOverflow: false,
          searchAndClear: true,
          honestNoMatch: true,
          errors,
        };
      },
    ),
);
writeFileSync(`${out}/browser.json`, `${JSON.stringify(proof, null, 2)}\n`);
console.log(`client-board browser: ${proof.length} width/theme cases passed`);

async function searchAndClear(page: Page, name: string): Promise<void> {
  await page.locator('[data-board-search]').fill('Har');
  await page.getByRole('option').first().waitFor({ state: 'visible' });
  await page.locator('[data-board-search]').press('Enter');
  await page.locator('.cbd__read').waitFor({ state: 'visible' });
  assert.equal(await page.locator('.clientboard__name').count(), 1);
  await page.locator('[data-funnel]').click();
  await page.locator('.cbd__clear').click();
  await page.locator('[data-funnel]').click();
  assert.equal(await page.locator('.clientboard__name').count(), 2);
  await page.locator('[data-board-search]').fill('nothing-matches-this');
  await page.locator('[data-board-search]').press('Enter');
  await page.getByText('No client matches that.', { exact: true }).waitFor();
  await page.screenshot({
    path: `${out}/${name}-empty.png`,
    animations: 'disabled',
  });
}
