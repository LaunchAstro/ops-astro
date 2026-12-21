// SPDX-License-Identifier: AGPL-3.0-only
/// <reference lib="dom" />
// The real route with made-up answers and the pinned renderer.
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
        await checkClientFacts(page);
        await searchAndClear(page, `${width}-${theme}`);
        await openCard(page);
        assert.deepEqual(errors, []);
        return {
          width,
          theme,
          nameVisible: true,
          pageOverflow: false,
          searchAndClear: true,
          honestNoMatch: true,
          opensCard: true,
          errors,
        };
      },
    ),
);
writeFileSync(`${out}/browser.json`, `${JSON.stringify(proof, null, 2)}\n`);
console.log(`client-board browser: ${proof.length} width/theme cases passed`);

async function checkClientFacts(page: Page): Promise<void> {
  const table = page.locator('[data-client-board] table');
  const headers = await table.locator('th .cbd__thl').allTextContents();
  assert.ok(headers.includes('Engagement') && headers.includes('Tags'));
  assert.ok(!headers.includes('Type') && !headers.includes('Services'));
  const row = table.locator('tbody tr').first();
  assert.equal(await row.locator('[data-key="engagement"]').textContent(), 'Retainer');
  const tags = row.locator('[data-key="tags"] .chip');
  assert.deepEqual(await tags.allTextContents(), ['Allied health']);
  await tags.scrollIntoViewIfNeeded();
  assert.ok(
    await tags.evaluate((chip) => {
      const box = chip.getBoundingClientRect();
      return (
        box.width > 0 &&
        box.left >= 0 &&
        box.right <= innerWidth &&
        chip.scrollWidth <= chip.clientWidth
      );
    }),
    'The tag fits the visible part of the board after scrolling.',
  );
}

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

async function openCard(page: Page): Promise<void> {
  await page.locator('[data-funnel]').click();
  await page.locator('.cbd__clear').click();
  await page.locator('[data-funnel]').click();
  await page.locator('.clientboard__name:text-is("Harbour Physio")').click();
  const panel = page.locator('[data-panel-id="clients"]');
  await panel.locator('[data-client-record]').waitFor({ state: 'visible' });
  const place = await panel.locator('[data-act="door"]').getAttribute('href');
  assert.ok(place !== null);
  const query = new URL(place, page.url()).searchParams;
  assert.equal(
    query.get('view'),
    'card',
    'The board opens an explicit card, preserving the book address.',
  );
  assert.equal(
    query.get('client'),
    await panel.locator('[data-client-record]').getAttribute('data-client-record'),
  );
  await panel.locator('.clcard__backt').waitFor({ state: 'visible' });
  assert.equal(await panel.locator('.clcard__backt').textContent(), 'Harbour Physio');
  assert.equal(
    await panel.locator('[data-field="client_type"] .clcard__fv').textContent(),
    'Retainer',
  );
  assert.deepEqual(await panel.locator('[data-client-tags] .chip').allTextContents(), [
    'Allied health',
  ]);
  assert.equal(await panel.locator('[data-client-services], [data-field="package"]').count(), 0);
}
