// SPDX-License-Identifier: AGPL-3.0-only
/// <reference lib="dom" />
// The real Clients/Leads route at both widths and themes, using made-up read answers.
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import type { Page } from 'playwright';
import { eachBuiltPage, withSignedInApp } from './app-pages.ts';
import { answerMadeUp } from './made-up-api.ts';
import { HARBOUR, MERIDIAN } from './made-up-access.ts';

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
        await page.locator('.clientboard__name').first().waitFor();
        assert.equal(
          await page.locator('.clientboard__name').count(),
          2,
          'Clients excludes both Lead rows.',
        );
        assert.deepEqual(await page.locator('.clientboard__name').allTextContents(), [
          HARBOUR.name,
          MERIDIAN.name,
        ]);
        await page.getByRole('tab', { name: 'Leads', exact: true }).click();
        await page.locator('.leads__name').first().waitFor();
        assert.equal(new URL(page.url()).hash, '#leads');
        assert.deepEqual(await page.locator('.leads__name').allTextContents(), [
          'Fresh Clinic',
          'Stale Clinic',
        ]);
        assert.deepEqual(await page.locator('.leads__age').allTextContents(), ['2d', '21d']);
        assert.equal(await page.locator('.leads__age.is-stale').textContent(), '21d');
        const stage = page.locator('[data-lead-facet="stage"]');
        assert.equal(await stage.isDisabled(), true);
        assert.equal(await stage.getAttribute('aria-pressed'), 'true');
        assert.equal(await stage.getAttribute('title'), 'All rows here have lifecycle Lead');
        const overflow = await page.evaluate(
          () => document.documentElement.scrollWidth > innerWidth,
        );
        assert.equal(overflow, false, 'Only the table region scrolls horizontally.');
        await page.screenshot({ path: `${out}/${width}-${theme}.png`, animations: 'disabled' });
        await filters(page);
        await page.getByRole('tab', { name: 'Clients', exact: true }).click();
        assert.equal(await page.locator('.clientboard__name').count(), 2);
        assert.deepEqual(errors, []);
        return {
          width,
          theme,
          clients: 2,
          leads: 2,
          ages: [2, 21],
          stageFixed: true,
          pageOverflow: false,
          filters: true,
          errors,
        };
      },
    ),
);
writeFileSync(`${out}/browser.json`, `${JSON.stringify(proof, null, 2)}\n`);
console.log(`leads browser: ${proof.length} width/theme cases passed`);

async function filters(page: Page): Promise<void> {
  await page.locator('.leads__search input').fill('Fresh');
  assert.equal(await page.locator('.leads__name').count(), 1);
  await page.getByRole('button', { name: 'Clear all', exact: true }).click();
  assert.equal(await page.locator('.leads__name').count(), 2);
  await page.locator('[data-lead-facet="week"]').click();
  assert.deepEqual(await page.locator('.leads__name').allTextContents(), ['Fresh Clinic']);
  await page.getByRole('button', { name: 'Clear all', exact: true }).click();
  await page.locator('[data-lead-facet="sitting"]').click();
  assert.deepEqual(await page.locator('.leads__name').allTextContents(), ['Stale Clinic']);
  await page.getByRole('button', { name: 'Clear all', exact: true }).click();
  await page.locator('.leads__search input').fill('unmatched');
  assert.equal(await page.locator('.leads__name').count(), 0);
  await page
    .getByText('No lead matches that. Drop a filter to widen the book.', { exact: true })
    .waitFor();
  await page.getByRole('button', { name: 'Clear all', exact: true }).click();
}
