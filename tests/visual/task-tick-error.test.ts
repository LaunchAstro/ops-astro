// SPDX-License-Identifier: AGPL-3.0-only
/// <reference lib="dom" />
import { expect, it } from 'vitest';
import { atRest } from './at-rest.ts';
import { load, openSide } from './capture.ts';
import { answerMadeUp } from './made-up-api.ts';
import { withSignedInApp } from './signed-in-app.ts';

it.each(['light', 'dark'] as const)(
  'keeps failed tick alerts below Rank in %s',
  async (colorScheme) => {
    await withSignedInApp(async ({ browser, packet, app, session }) => {
      const side = await openSide(browser, packet, 1480, { app, session, colorScheme });
      await answerMadeUp(side.context);
      await side.context.route('**/api/b/*/task/set_adhoc', (route) =>
        route.fulfill({ status: 503, json: { ok: false } }),
      );
      const page = await load(side, packet, new URL('/task/T-1', app).href);
      page.setDefaultTimeout(5000);
      await page.locator('main [data-panel-door="open"]').click();
      const facts = page.locator('.dtp .mstrip');
      await facts.locator('[data-tick="adhoc"]').click();
      const alert = facts.getByRole('alert');
      await alert.waitFor();
      const checkWidth = async (width: number): Promise<void> => {
        await page.setViewportSize({ width, height: 900 });
        // Two places are read one after the other: both once the new width is laid out.
        await atRest(page);
        const priority = await facts.locator('.mstrip__priority').boundingBox();
        const error = await alert.boundingBox();
        if (!priority || !error) throw new Error('Missing priority or alert');
        expect(error.y).toBeGreaterThanOrEqual(priority.y + priority.height);
      };
      await checkWidth(1480);
      await checkWidth(390);
      await side.context.close();
    });
  },
  60000,
);
