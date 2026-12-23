// SPDX-License-Identifier: AGPL-3.0-only
/// <reference lib="dom" />
import { expect, it } from 'vitest';
import { load, openSide } from './capture.ts';
import { answerMadeUp } from './made-up-api.ts';
import { withSignedInApp } from './signed-in-app.ts';

// #3627: the full page opened from the task panel closes that panel (#3408),
// and a panel opened from the task's own page stays open.
it('closes the panel its door opened the page from, and keeps one the page opened', async () => {
  await withSignedInApp(async ({ browser, packet, app, session }) => {
    const side = await openSide(browser, packet, 1480, { app, session, colorScheme: 'light' });
    await answerMadeUp(side.context);
    const page = await load(side, packet, new URL('/tasks/', app).href);
    page.setDefaultTimeout(5000);
    const panel = page.locator('[data-task-panel]');

    await page.locator('tr[data-row]').first().locator('td').first().click();
    await panel.waitFor();
    await page.locator('[data-panel-id="task"] [data-act="door"]').click();
    await page.waitForURL(/\/task\/[^/]+$/u);
    await panel.waitFor({ state: 'detached' });

    await page.locator('main [data-panel-door="open"]').click();
    await panel.waitFor();
    // Two frames and a pause: a close on the page's own task would land by now.
    await page.evaluate(
      () =>
        new Promise<void>((done) => {
          requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(done, 500)));
        }),
    );
    expect(await panel.count()).toBe(1);
    await side.context.close();
  });
}, 60000);
