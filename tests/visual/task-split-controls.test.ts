// SPDX-License-Identifier: AGPL-3.0-only
/// <reference lib="dom" />
/* oxlint-disable no-await-in-loop -- one viewport at a time */
//
// #3781: the split page's delete request, Restart, Propose and Top up at desktop
// and phone widths. Each is seen whole inside the screen, and the page never
// scrolls sideways. `TASK_SPLIT_SHOTS` names a folder for the pictures.
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { BrowserContext, Page } from 'playwright';
import { expect, it } from 'vitest';
import { launchChromium } from '../support/chromium.ts';
import { openSide } from './capture.ts';
import { answerMadeUp } from './made-up-api.ts';
import { DETAIL } from './made-up-rows.ts';
import { readPacket } from './packet.ts';
import { madeUpSession, serveApp } from './signed-in-app.ts';

const STOPPED = {
  taskId: DETAIL.id,
  outcome: 'ready',
  sourceRevision: 3,
  complete: true,
  next: null,
  events: [],
  runs: [
    {
      runId: 'run-1',
      lineageId: 'lineage-1',
      versionId: 'version-1',
      state: 'claimed',
      taskRevisionAtRequest: 1,
      createdAt: '2026-11-14T10:00:00Z',
      runOutcome: { attemptId: 'attempt-1', outcome: 'cancelled', endCode: 'TASK_CANCELLED' },
    },
  ],
};

const WAITING = {
  ...DETAIL,
  capCurrency: 'AUD',
  envelope: {
    id: 'env-1',
    capId: 'cap-1',
    currency: 'AUD',
    maximumMinor: 250_000,
    heldMinor: 0,
    actualMinor: 180_000,
  },
  deleteRequest: {
    id: 'request-1',
    reason: 'The client asked for this work twice, and the other task is further along.',
    byAgent: true,
    requestedBy: 'Drafting helper',
    requestedAt: '2026-11-01T00:00:00.000Z',
    expiresAt: '2026-11-08T00:00:00.000Z',
  },
};

async function route(context: BrowserContext): Promise<void> {
  await answerMadeUp(context);
  const answers = {
    'task/read': { ok: true, task: WAITING },
    'task/execution': { ok: true, execution: STOPPED },
    'session/capabilities': {
      ok: true,
      personId: 'person-1',
      businessKey: 'alpha',
      grants: [
        { collection: 'task', action: 'read' },
        { collection: 'task', action: 'write' },
        { collection: 'task', action: 'decide' },
        { collection: 'billing', action: 'decide' },
      ],
    },
  };
  for (const [path, body] of Object.entries(answers)) {
    await context.route(`**/api/b/*/${path}`, (request) => request.fulfill({ json: body }));
  }
}

async function seenWhole(page: Page, selector: string, width: number): Promise<void> {
  const control = page.locator(selector);
  await control.scrollIntoViewIfNeeded();
  const box = await control.boundingBox();
  expect(box, selector).not.toBeNull();
  expect(box?.x ?? -1, selector).toBeGreaterThanOrEqual(0);
  expect((box?.x ?? 0) + (box?.width ?? width + 1), selector).toBeLessThanOrEqual(width);
}

it('shows the four controls whole at desktop and phone widths', async () => {
  const previous = process.env['VITE_OPS_TASK_SPLIT'];
  process.env['VITE_OPS_TASK_SPLIT'] = 'true';
  const served = await serveApp();
  if (previous === undefined) delete process.env['VITE_OPS_TASK_SPLIT'];
  else process.env['VITE_OPS_TASK_SPLIT'] = previous;
  const browser = await launchChromium();
  const temp = mkdtempSync(join(tmpdir(), 'task-split-controls-'));
  const shots = process.env['TASK_SPLIT_SHOTS'];
  if (shots !== undefined) mkdirSync(shots, { recursive: true });
  try {
    for (const width of [1480, 390]) {
      const { context } = await openSide(browser, { ...readPacket(), height: 1000 }, width, {
        app: served.app,
        colorScheme: 'light',
        session: madeUpSession(served.app, temp),
      });
      try {
        await route(context);
        const page = await context.newPage();
        await page.goto(new URL('/task/T-1', served.app).href);
        await page.locator('.dsplit [data-act="confirm-delete"] button').waitFor();
        const shot = async (name: string): Promise<void> => {
          if (shots === undefined) return;
          await page.screenshot({ path: join(shots, `controls-${name}-${width}.png`) });
        };
        await seenWhole(page, '[data-act="confirm-delete"] button', width);
        await seenWhole(page, '[data-act="keep"] button', width);
        await seenWhole(page, '[data-run-restart]', width);
        await shot('head');
        await page
          .locator('.dsplit__task')
          .getByRole('tab', { name: /^Agent/u })
          .click();
        await seenWhole(page, '[data-top-up="submit"]', width);
        await seenWhole(page, '[data-propose="submit"]', width);
        await shot('agent');
        const across = await page.evaluate(() => document.documentElement.scrollWidth);
        expect(across).toBeLessThanOrEqual(width);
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
