// SPDX-License-Identifier: AGPL-3.0-only
/// <reference lib="dom" />
/* oxlint-disable no-await-in-loop -- one viewport and theme at a time */
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { BrowserContext, Page, Locator } from 'playwright';
import { expect, it } from 'vitest';
import { launchChromium } from '../support/chromium.ts';
import { madeUpSession, serveApp } from './signed-in-app.ts';
import { answerMadeUp } from './made-up-api.ts';
import { atRest } from './at-rest.ts';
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
    const cases = [1480, 900, 480].flatMap((width) =>
      (['light', 'dark'] as const).map((colorScheme) => ({ width, colorScheme })),
    );
    for (const { width, colorScheme } of cases) {
      const side = await openSide(browser, { ...readPacket(), height: 1000 }, width, {
        app: served.app,
        colorScheme,
        session: madeUpSession(served.app, temp),
      });
      const context = side.context;
      try {
        await routeTask(context);
        const page = await context.newPage();
        const errors = await openTask(page, served.app);
        await checkBounds(page, width);
        expect(errors).toEqual([]);
        if (shots !== undefined)
          await page.screenshot({
            path: join(shots, `${width}-${colorScheme}.png`),
            fullPage: false,
          });
        await checkRichDescription(page);
        if (width > 900) await checkDesktop(page, width);
        else await checkTimeRows(page, width === 900 ? 1 : 2);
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

async function routeTask(context: BrowserContext): Promise<void> {
  await answerMadeUp(context);
  let keptWidth: number | undefined;
  let description = Array.from(
    { length: 30 },
    (_, i) => `Paragraph ${i + 1}. A description that makes the task scroll.`,
  ).join('\n\n');
  let revision = DETAIL.revision;
  await context.route('**/api/b/*/task/update', (route) => {
    const body = route.request().postDataJSON() as {
      expectedRevision: number;
      fields: { description?: string };
    };
    expect(body.expectedRevision).toBe(revision);
    if (body.fields.description !== undefined) description = body.fields.description;
    revision++;
    return route.fulfill({ json: { recordId: DETAIL.id, revision } });
  });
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
          description,
          revision,
        },
      },
    }),
  );
}
async function checkBounds(page: Page, width: number): Promise<void> {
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
  if (width > 900) await checkInView(page);
}
async function checkDesktop(page: Page, width: number): Promise<void> {
  const grip = page.getByRole('separator', { name: 'Resize task conversation' });
  expect(await grip.getAttribute('aria-valuenow')).toBe(String(Math.round(width * 0.3)));
  await drag(grip, page, -64);
  await expect
    .poll(() => grip.getAttribute('aria-valuenow'))
    .toBe(String(Math.round(width * 0.3) + 64));
  await page.reload();
  await page.locator('.dsplit').waitFor();
  await expect
    .poll(() => grip.getAttribute('aria-valuenow'))
    .toBe(String(Math.round(width * 0.3) + 64));
  await drag(grip, page, -1000);
  await expect.poll(() => grip.getAttribute('aria-valuenow')).toBe(String(Math.floor(width * 0.6)));
  await atRest(page);
  const widest = await page.locator('.dsplit__task').evaluate((element) => ({
    right: element.getBoundingClientRect().right,
    children: [...element.querySelectorAll('.tf__row')].map(
      (row) => row.getBoundingClientRect().right,
    ),
  }));
  expect(widest.children.every((right) => right <= widest.right)).toBe(true);
  await checkTimeRows(page, 1);
  await drag(grip, page, 1000);
  await expect.poll(() => grip.getAttribute('aria-valuenow')).toBe('300');
  await checkTimeRows(page, 2);
  await grip.press('Home');
  await expect.poll(() => grip.getAttribute('aria-valuenow')).toBe(String(Math.round(width * 0.3)));
  await checkSticky(page);
}
async function drag(grip: Locator, page: Page, by: number): Promise<void> {
  const box = await grip.boundingBox();
  if (box === null) throw new Error('The split grip is hidden');
  const x = box.x + box.width / 2;
  const y = box.y + Math.min(100, box.height / 2);
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + by, y, { steps: 4 });
  await page.mouse.up();
}

async function checkSticky(page: Page): Promise<void> {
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
  await checkInView(page);
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
}

async function openTask(page: Page, app: URL): Promise<string[]> {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(new URL('/task/T-1', app).href);
  await page
    .locator('.dsplit')
    .waitFor({ timeout: 8000 })
    .catch(async (error: unknown) => {
      throw new Error(
        `${String(error)}\nBody: ${await page.locator('body').textContent()}\nErrors: ${JSON.stringify(errors)}`,
      );
    });
  // The split measures the bar and its own top once drawn, so it moves after it is visible.
  await atRest(page);
  return errors;
}

async function checkInView(page: Page): Promise<void> {
  await atRest(page);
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
}

async function checkRichDescription(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Edit description', exact: true }).click();
  const box = page.getByRole('textbox', { name: 'Description', exact: true });
  await box.waitFor();
  await box.fill('A rich description');
  await box.press('ControlOrMeta+a');
  await box.press('ControlOrMeta+b');
  expect(await box.locator('strong').textContent()).toBe('A rich description');
  await box.press('ControlOrMeta+Enter');
  await page.getByRole('button', { name: 'Edit description', exact: true }).waitFor();
  expect(await page.locator('[data-writing="description"] strong').textContent()).toBe(
    'A rich description',
  );
}

async function checkTimeRows(page: Page, maximum: number): Promise<void> {
  const controls = page.locator('.dsplit__chat .ttime__controls');
  await controls.scrollIntoViewIfNeeded();
  await atRest(page);
  const rows = await controls.evaluate((element) => {
    const centres = [...element.children]
      .filter((child) => !child.hasAttribute('hidden'))
      .map((child) => {
        const box = child.getBoundingClientRect();
        return box.top + box.height / 2;
      });
    return centres.filter((centre, at) =>
      centres.slice(0, at).every((earlier) => Math.abs(earlier - centre) > 4),
    ).length;
  });
  expect(rows).toBeLessThanOrEqual(maximum);
}
