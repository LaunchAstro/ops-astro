// SPDX-License-Identifier: AGPL-3.0-only
//
// The brand voice questionnaire on the width-and-theme harness: Harbour Physio's
// made-up answers, seen by a teammate as the labelled preview, in light and dark at 1480, 900
// and 390 in the pinned headless shell. The first page draws its six sections with minutes and
// progress; the first section draws its questions, each box held, with nothing scrolling
// sideways and no private style. No browser, no capture: the
// launch fails the test, never skips it.

import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Browser } from 'playwright';
import { afterAll, describe, expect, it } from 'vitest';
import { launchChromium } from '../support/chromium.ts';
import { captureBuiltPages, MADE_UP_PARAMS, madeUpSession, serveApp } from '../visual/app-pages.ts';
import { load, openSide } from '../visual/capture.ts';
import { comparePng } from '../visual/compare.ts';
import { answerMadeUp } from '../visual/made-up-api.ts';
import { fetchAssets, MODE, readAssets, readPacket, themesOf } from '../visual/packet.ts';
import { addressOf, report } from '../visual/report.ts';

const scratch = mkdtempSync(join(tmpdir(), 'brand-voice-captures-'));
afterAll(() => {
  rmSync(scratch, { recursive: true, force: true });
});

const WIDTHS = [1480, 900, 390];
const PAGE = 'portal:brand-voice';
const ENTRY = new URL('../visual/client-grant-entry.tsx', import.meta.url).pathname;

type Packet = ReturnType<typeof readPacket>;
interface At {
  readonly browser: Browser;
  readonly packet: Packet;
  readonly app: URL;
  readonly session: string;
}

/** The first page at every width and theme: the report passes and each dark picture differs. */
async function capturedEverywhere(at: At, out: string): Promise<void> {
  const themes = themesOf(at.packet);
  expect(themes).toContain('dark');
  const shots = await captureBuiltPages({ ...at, widths: WIDTHS, themes, out, pages: [PAGE] });
  const all = report({ ...at.packet, widths: WIDTHS }, [PAGE], shots);
  expect(all.failed, all.lines.join('\n')).toBe(0);
  const file = (width: number, theme: string): Buffer =>
    readFileSync(join(out, `${PAGE}@${String(width)}-${theme}.page.png`));
  for (const width of WIDTHS) {
    const same = comparePng(`${PAGE}@${String(width)}`, file(width, 'light'), file(width, 'dark'));
    expect(same.pass, `${PAGE}@${String(width)} dark draws the same as light`).toBe(false);
  }
}

/** The first section opened at `width` in `theme`, as the preview draws it. */
async function sectionDrawn(at: At, width: number, theme: 'light' | 'dark'): Promise<void> {
  const { browser, packet, app, session } = at;
  const side = await openSide(browser, packet, width, { app, session, colorScheme: theme });
  try {
    await answerMadeUp(side.context);
    await side.context.route(/\/portal\/[^/]+\//u, async (route) => {
      if (route.request().resourceType() !== 'document') return await route.fallback();
      const response = await route.fetch();
      const body = (await response.text()).replace('/src/main.tsx', `/@fs${ENTRY}`);
      return await route.fulfill({ response, body });
    });
    const address = new URL(addressOf(PAGE, MADE_UP_PARAMS) ?? '/', app).href;
    const shown = await load(side, packet, address);
    const at3 = `${String(width)} ${theme}`;
    await shown.waitForSelector('[data-voice-mode="preview"]', { timeout: 10_000 });
    expect(await shown.locator('[data-voice-section]').count(), at3).toBe(6);
    expect(await shown.locator('[data-voice-statement]').count(), at3).toBe(1);
    expect(await shown.textContent('[data-screen="brand-voice"]'), at3).toContain(
      'The client answers this',
    );
    await shown.click('[data-voice-section] [data-voice-open] button');
    await shown.waitForSelector('[data-voice-open-section]');
    expect(await shown.locator('[data-question]').count(), at3).toBeGreaterThan(5);
    expect(
      await shown.locator('[data-question] :is(input, textarea, button):enabled').count(),
    ).toBe(await shown.locator('[data-voice-note] button:enabled').count());
    const sideways = await shown.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(sideways, `${at3} scrolls sideways`).toBe(0);
    expect(
      await shown.locator('[data-screen="brand-voice"] [style]:not(.meter__fill)').count(),
      `${at3} draws a private style`,
    ).toBe(0);
  } finally {
    await side.context.close();
  }
}

async function brandVoiceHarnessCapture(): Promise<void> {
  const packet = readPacket();
  await fetchAssets(readAssets(), packet);
  const browser = await launchChromium(MODE);
  const { app, close } = await serveApp();
  try {
    const out = join(scratch, 'brand-voice');
    const at = { browser, packet, app, session: madeUpSession(app, out) };
    await capturedEverywhere(at, out);
    for (const width of WIDTHS) {
      for (const theme of themesOf(packet)) {
        // oxlint-disable-next-line no-await-in-loop -- one page at a time
        await sectionDrawn(at, width, theme === 'dark' ? 'dark' : 'light');
      }
    }
  } finally {
    await browser.close();
    await close();
  }
}

describe('the brand voice questionnaire on the width-and-theme harness', () => {
  it(
    'captures the questionnaire as a preview, its sections and its first section, in light and dark at 1480, 900 and 390',
    brandVoiceHarnessCapture,
    600_000,
  );
});
