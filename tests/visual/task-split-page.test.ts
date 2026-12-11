// SPDX-License-Identifier: AGPL-3.0-only
/// <reference lib="dom" />
/* oxlint-disable no-await-in-loop -- one viewport and theme at a time */
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { launchChromium } from '../support/chromium.ts';
import { madeUpSession, serveApp } from './signed-in-app.ts';
import { answerMadeUp } from './made-up-api.ts';
import { DETAIL } from './made-up-rows.ts';
import { openSide } from './capture.ts';
import { readPacket } from './packet.ts';

it('keeps the mounted split usable at desktop, tablet and narrow widths in both themes', async () => {
  const previous = process.env['VITE_OPS_TASK_SPLIT'];
  process.env['VITE_OPS_TASK_SPLIT'] = 'true';
  const served = await serveApp();
  if (previous === undefined) delete process.env['VITE_OPS_TASK_SPLIT'];
  else process.env['VITE_OPS_TASK_SPLIT'] = previous;
  const browser = await launchChromium();
  const temp = mkdtempSync(join(tmpdir(), 'task-split-'));
  const shots = process.env['TASK_SPLIT_SHOTS'];
  if (shots !== undefined) mkdirSync(shots, { recursive: true });
  try {
    for (const width of [1480, 900, 480])
      for (const colorScheme of ['light', 'dark'] as const) {
        const side = await openSide(browser, { ...readPacket(), height: 1000 }, width, {
          app: served.app,
          colorScheme,
          session: madeUpSession(served.app, temp),
        });
        const context = side.context;
        try {
          await answerMadeUp(context);
          let keptWidth: number | undefined;
          await context.route('**/api/b/*/preference/read', (route) =>
            route.fulfill({
              json: { preferences: keptWidth === undefined ? {} : { 'task.chatWidth': keptWidth } },
            }),
          );
          await context.route('**/api/b/*/preference/save', (route) => {
            const body = route.request().postDataJSON() as { preference: string; value: number };
            if (body.preference === 'task.chatWidth') keptWidth = body.value;
            return route.fulfill({ json: { recordId: null, revision: null } });
          });
          await context.route('**/api/b/*/task/read', (route) =>
            route.fulfill({
              json: {
                task: {
                  ...DETAIL,
                  description: Array.from(
                    { length: 30 },
                    (_, i) => `Paragraph ${i + 1}. A description that makes the task scroll.`,
                  ).join('\n\n'),
                },
              },
            }),
          );
          const page = await context.newPage();
          const errors: string[] = [];
          page.on('pageerror', (error) => errors.push(error.message));
          await page.goto(new URL('/task/T-1', served.app).href);
          await page
            .locator('.dsplit')
            .waitFor({ timeout: 8000 })
            .catch(async (error: unknown) => {
              throw new Error(
                `${String(error)}\nBody: ${await page.locator('body').textContent()}\nErrors: ${JSON.stringify(errors)}`,
              );
            });
          expect(await page.locator('.dsplit__task [data-panel-field="name"]').textContent()).toBe(
            DETAIL.title,
          );
          expect(await page.locator('.dsplit__chat [data-comments="section"]').count()).toBe(1);
          const grip = page.getByRole('separator', { name: 'Resize task conversation' });
          expect(await grip.isVisible()).toBe(width > 900);
          const bounds = await page.locator('.dsplit').evaluate((element) => ({
            right: element.getBoundingClientRect().right,
            page: document.documentElement.scrollWidth,
            viewport: innerWidth,
          }));
          expect(bounds.right).toBeLessThanOrEqual(width);
          expect(bounds.page).toBeLessThanOrEqual(width);
          if (width > 900) {
            expect(await grip.getAttribute('aria-valuenow')).toBe(String(Math.round(width * 0.3)));
            const drag = async (by: number): Promise<void> => {
              const box = await grip.boundingBox();
              if (box === null) throw new Error('The split grip is hidden');
              const x = box.x + box.width / 2;
              const y = box.y + Math.min(100, box.height / 2);
              await page.mouse.move(x, y);
              await page.mouse.down();
              await page.mouse.move(x + by, y, { steps: 4 });
              await page.mouse.up();
            };
            await drag(-64);
            await expect
              .poll(() => grip.getAttribute('aria-valuenow'))
              .toBe(String(Math.round(width * 0.3) + 64));
            await page.reload();
            await page.locator('.dsplit').waitFor();
            await expect
              .poll(() => grip.getAttribute('aria-valuenow'))
              .toBe(String(Math.round(width * 0.3) + 64));
            await drag(-1000);
            await expect
              .poll(() => grip.getAttribute('aria-valuenow'))
              .toBe(String(Math.floor(width * 0.6)));
            const widest = await page
              .locator('.dsplit__task')
              .evaluate((element) => ({
                right: element.getBoundingClientRect().right,
                children: [...element.querySelectorAll('.tf__row')].map(
                  (row) => row.getBoundingClientRect().right,
                ),
              }));
            expect(widest.children.every((right) => right <= widest.right)).toBe(true);
            await drag(1000);
            await expect.poll(() => grip.getAttribute('aria-valuenow')).toBe('300');
            await grip.press('Home');
            await expect
              .poll(() => grip.getAttribute('aria-valuenow'))
              .toBe(String(Math.round(width * 0.3)));
            await page.evaluate(() => window.scrollTo({ top: 700, behavior: 'instant' }));
            await expect
              .poll(() =>
                page
                  .locator('.dsplit__chat')
                  .evaluate(
                    (element) =>
                      element.getBoundingClientRect().top -
                      (document.querySelector('.chrome')?.getBoundingClientRect().bottom ?? 0),
                  ),
              )
              .toBeGreaterThanOrEqual(0);
            const sticky = await page.locator('.dsplit__chat').evaluate((element) => ({
              top: element.getBoundingClientRect().top,
              bottom: element.getBoundingClientRect().bottom,
              chrome: document.querySelector('.chrome')?.getBoundingClientRect().bottom ?? 0,
              height: innerHeight,
            }));
            expect(sticky.top).toBeGreaterThanOrEqual(sticky.chrome);
            expect(sticky.bottom).toBeLessThanOrEqual(sticky.height + 1);
            const composer = page.locator('.dsplit__chat textarea').last();
            const box = await composer.boundingBox();
            expect(box).not.toBeNull();
            expect((box?.y ?? 0) + (box?.height ?? 0)).toBeLessThanOrEqual(1000);
            await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
          }
          expect(errors).toEqual([]);
          if (shots !== undefined)
            await page.screenshot({
              path: join(shots, `${width}-${colorScheme}.png`),
              fullPage: true,
            });
        } finally {
          await context.close();
        }
      }
  } finally {
    await browser.close();
    await served.close();
    rmSync(temp, { recursive: true, force: true });
  }
}, 120_000);
