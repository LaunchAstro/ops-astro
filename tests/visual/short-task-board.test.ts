// SPDX-License-Identifier: AGPL-3.0-only
/// <reference lib="dom" />

import type { Page } from 'playwright';
import { expect, it } from 'vitest';
import { load, openSide } from './capture.ts';
import { answerMadeUp, madeUpAnswer, TASKS } from './made-up-api.ts';
import { withSignedInApp } from './signed-in-app.ts';

async function checkMenu(page: Page, key: string): Promise<void> {
  const trigger = page.locator(`td[data-key="${key}"] .cbd__edb`);
  await trigger.scrollIntoViewIfNeeded();
  const head = page.locator(`th[data-key="${key}"]`);
  const row = page.locator('tr[data-row]');
  const before = [await head.boundingBox(), await row.boundingBox()];
  await trigger.click();
  const menu = page.locator('.cbd__ed [role="listbox"]');
  await menu.waitFor();
  expect([await head.boundingBox(), await row.boundingBox()]).toEqual(before);
  const options = menu.getByRole('option');
  expect(await options.count()).toBeGreaterThan(0);
  expect(
    await options.evaluateAll((items) =>
      items.every((item) => {
        const box = item.getBoundingClientRect();
        return item.contains(
          document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2),
        );
      }),
    ),
  ).toBe(true);
  await menu.press('Escape');
  await expect.poll(() => trigger.evaluate((el) => el === document.activeElement)).toBe(true);
}

async function checkCompactColumn(page: Page): Promise<void> {
  const header = page.locator('th[data-key="assignee"]');
  expect(await header.getByRole('button', { name: 'Assignee' }).count()).toBe(1);
  expect(await header.locator('.cbd__thl').isVisible()).toBe(false);
  // Until the board has measured its card it lays the columns out on a 1200px
  // stand-in (`board-hooks.ts`), so the row can show before the widths settle.
  await expect
    .poll(async () => (await header.boundingBox())?.width, { timeout: 5000 })
    .toBeCloseTo(52, 0);
  const column = await header.boundingBox();
  const icon = await header.locator('.icon').boundingBox();
  const avatar = await page.locator('td[data-key="assignee"] .av').boundingBox();
  if (!column || !icon || !avatar) throw new Error('Missing Assignee heading or avatar');
  expect(column.width).toBeCloseTo(52, 0);
  expect(icon.x + icon.width / 2).toBeCloseTo(column.x + column.width / 2, 0);
  expect(avatar.x + avatar.width / 2).toBeCloseTo(column.x + column.width / 2, 0);
}

async function checkEstimate(page: Page, selected: string): Promise<void> {
  const cell = page.locator('td[data-key="estimate"]');
  const trigger = cell.locator('.cbd__edb');
  const value = cell.locator('.cbd__dim, .cbd__est');
  await trigger.scrollIntoViewIfNeeded();
  expect(await value.textContent()).toBe(selected === 'Not set' ? '—' : selected);
  const offset = () =>
    value.evaluate((el) => {
      const box = el.getBoundingClientRect();
      const column = el.closest('td')!.getBoundingClientRect();
      return box.left + box.width / 2 - (column.left + column.width / 2);
    });
  expect(await offset()).toBeCloseTo(0, 0);
  expect(await trigger.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await trigger.click();
  const menu = cell.getByRole('listbox');
  await menu.waitFor();
  expect(await value.isVisible()).toBe(true);
  expect(await offset()).toBeCloseTo(0, 0);
  const options = menu.getByRole('option');
  expect(await options.count()).toBe(8);
  expect(await options.first().textContent()).toBe('15m');
  expect(await options.last().textContent()).toBe('Not set');
  expect(await menu.getByRole('option', { selected: true }).textContent()).toBe(selected);
  const bounds = await menu.evaluate((el) => {
    const top = el.getBoundingClientRect().top + el.clientTop;
    return { top, bottom: top + el.clientHeight };
  });
  const first = await options.first().boundingBox();
  const last = await options.last().boundingBox();
  if (!first || !last) throw new Error('Missing estimate options');
  expect(first.y).toBeGreaterThanOrEqual(bounds.top);
  expect(last.y + last.height).toBeLessThanOrEqual(bounds.bottom);
  await menu.press('Escape');
}

async function checkShortViewport(page: Page): Promise<void> {
  await page.addStyleTag({ content: 'body { min-height: 200vh; }' });
  await page.setViewportSize({ width: 1280, height: 410 });
  const trigger = page.locator('td[data-key="estimate"] .cbd__edb');
  await trigger.evaluate((el) => el.scrollIntoView({ block: 'center' }));
  await trigger.click();
  const menu = page.locator('.cbd__ed [role="listbox"]');
  expect(await menu.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);
  await menu.press('End');
  await expect
    .poll(() =>
      menu
        .getByRole('option')
        .last()
        .evaluate((el) => {
          const box = el.getBoundingClientRect();
          return (
            box.bottom <= window.innerHeight &&
            el.contains(document.elementFromPoint(box.left + 1, box.bottom - 1))
          );
        }),
    )
    .toBe(true);
  await menu.press('Escape');
}

it.each(['light', 'dark'] as const)(
  'opens menus clear of a one-row board in %s',
  async (colorScheme) => {
    await withSignedInApp(async ({ browser, packet, app, session }) => {
      const side = await openSide(browser, packet, 1080, { app, session, colorScheme });
      await answerMadeUp(side.context);
      let estimateMinutes: number | null = null;
      await side.context.route('**/api/b/*/task/board', async (route) => {
        const answer = madeUpAnswer(new URL(route.request().url()).pathname);
        if (!answer || !('json' in answer)) throw new Error('Missing board fixture');
        await route.fulfill({
          json: { ...(answer.json as object), tasks: [{ ...TASKS[0], estimateMinutes }] },
        });
      });
      const page = await load(side, packet, new URL('/tasks/', app).href);
      page.setDefaultTimeout(5000);
      await page.locator('tr[data-row]').waitFor();
      await checkCompactColumn(page);
      // The Stage column, the other menu here, left the board in #3408.
      expect(await page.locator('th[data-key="stage"]').count()).toBe(0);
      await checkMenu(page, 'assignee');
      const menu = page.locator('.cbd__ed [role="listbox"]');
      await page.locator('td[data-key="assignee"] .cbd__edb').click();
      await menu.waitFor();
      await page.setViewportSize({ width: 390, height: 700 });
      await menu.waitFor({ state: 'detached' });
      await checkMenu(page, 'assignee');
      await checkCompactColumn(page);
      await page.setViewportSize({ width: 1480, height: 700 });
      await page.locator('th[data-key="assignee"] .cbd__thl').waitFor();
      expect(await page.locator('[data-grip="assignee"]').isVisible()).toBe(true);

      await checkEstimate(page, 'Not set');
      estimateMinutes = 15;
      const timed = await load(side, packet, new URL('/tasks/', app).href);
      await timed.setViewportSize({ width: 1280, height: 700 });
      await checkEstimate(timed, '15m');
      await checkShortViewport(timed);
      await timed.close();

      // Make the page tall enough to scroll this row out of sight.
      await page.addStyleTag({ content: 'body { min-height: 200vh; }' });
      await page.locator('td[data-key="assignee"] .cbd__edb').click();
      await menu.waitFor();
      await page.evaluate(() => window.scrollTo(0, window.innerHeight));
      expect((await page.locator('tr[data-row]').boundingBox())!.y).toBeLessThan(0);
      await expect.poll(() => menu.isVisible()).toBe(false);
    });
  },
  120_000,
);
