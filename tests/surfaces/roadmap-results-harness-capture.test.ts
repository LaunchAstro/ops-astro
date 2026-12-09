// SPDX-License-Identifier: AGPL-3.0-only
//
// The Scaling Roadmap results page on the width-and-theme harness, in light and dark at 1480,
// 900 and 390 in the pinned headless shell, seen by a teammate as the labelled preview. With
// Harbour Physio's made-up answers (none of section five) it draws the count still needed; with
// all 24 answered (a case from `tests/records/roadmap-score-cases.json`) it draws the score,
// the eight stages and the four areas. The harness captures both states, six pictures each.
// Nothing scrolls sideways and no private style is drawn. No browser, no capture: the launch
// fails the test, never skips it.

import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Browser, Page } from 'playwright';
import { afterAll, describe, expect, it } from 'vitest';
import type { QuestionnaireGetResult } from '../../packages/core-wire/src/index.ts';
import { launchChromium } from '../support/chromium.ts';
import { captureBuiltPages, MADE_UP_PARAMS, madeUpSession, serveApp } from '../visual/app-pages.ts';
import { load, openSide } from '../visual/capture.ts';
import { comparePng } from '../visual/compare.ts';
import { answerMadeUp, madeUpAnswer } from '../visual/made-up-api.ts';
import { fetchAssets, MODE, readAssets, readPacket, themesOf } from '../visual/packet.ts';
import { addressOf, report } from '../visual/report.ts';

const scratch = mkdtempSync(join(tmpdir(), 'roadmap-captures-'));
afterAll(() => {
  rmSync(scratch, { recursive: true, force: true });
});

const WIDTHS = [1480, 900, 390];
const PAGE = 'portal:brand-voice-roadmap';
const ENTRY = new URL('../visual/client-grant-entry.tsx', import.meta.url).pathname;

const { cases } = JSON.parse(
  readFileSync(new URL('../records/roadmap-score-cases.json', import.meta.url), 'utf8'),
) as {
  readonly cases: readonly {
    readonly name: string;
    readonly answers: QuestionnaireGetResult['questionnaire']['answers'];
    readonly expected: { readonly overall: number };
  }[];
};
const TEN_YES = cases.find((each) => each.name.startsWith('ten Yes'));

type Packet = ReturnType<typeof readPacket>;
interface At {
  readonly browser: Browser;
  readonly packet: Packet;
  readonly app: URL;
  readonly session: string;
}

/**
 * The page at every width and theme, through the harness: the report passes, each of the six
 * pictures is written, and each dark picture differs from its light one. `answers` are made-up
 * reads by address, as the harness takes them.
 */
async function capturedEverywhere(
  at: At,
  out: string,
  answers: Readonly<Record<string, unknown>> = {},
): Promise<(width: number, theme: string) => Buffer> {
  const themes = themesOf(at.packet);
  expect(themes).toContain('dark');
  const shots = await captureBuiltPages({
    ...at,
    widths: WIDTHS,
    themes,
    out,
    pages: [PAGE],
    answers,
  });
  const all = report({ ...at.packet, widths: WIDTHS }, [PAGE], shots);
  expect(all.failed, all.lines.join('\n')).toBe(0);
  expect(shots.filter((shot) => shot.picture !== null)).toHaveLength(WIDTHS.length * themes.length);
  const file = (width: number, theme: string): Buffer =>
    readFileSync(join(out, `${PAGE}@${String(width)}-${theme}.page.png`));
  for (const width of WIDTHS) {
    const same = comparePng(`${PAGE}@${String(width)}`, file(width, 'light'), file(width, 'dark'));
    expect(same.pass, `${PAGE}@${String(width)} dark draws the same as light`).toBe(false);
  }
  return file;
}

/**
 * Both states through the harness: Harbour's answers (the count still needed), then all 24
 * answered (the score). Each scored picture differs from the not-yet picture at its width and
 * theme, so the six scored pictures are the scored page, not the count again.
 */
async function bothStatesCaptured(at: At): Promise<void> {
  const notYet = await capturedEverywhere(at, join(scratch, 'not-yet'));
  const scored = await capturedEverywhere(at, join(scratch, 'scored'), {
    'questionnaire/get': harbourWith(TEN_YES?.answers ?? {}),
  });
  for (const width of WIDTHS) {
    for (const theme of themesOf(at.packet)) {
      const name = `${PAGE}@${String(width)}-${theme}`;
      const same = comparePng(name, notYet(width, theme), scored(width, theme));
      expect(same.pass, `${name}: the scored capture draws the not-yet page`).toBe(false);
    }
  }
}

/** Harbour's made-up questionnaire, with the given answers added. */
function harbourWith(answers: QuestionnaireGetResult['questionnaire']['answers']): unknown {
  const read = madeUpAnswer('/api/b/alpha/questionnaire/get');
  const json = (read !== undefined && 'json' in read ? read.json : {}) as QuestionnaireGetResult;
  return {
    ...json,
    questionnaire: {
      ...json.questionnaire,
      answers: { ...json.questionnaire.answers, ...answers },
    },
  };
}

async function checkDrawn(shown: Page, at3: string): Promise<void> {
  const sideways = await shown.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(sideways, `${at3} scrolls sideways`).toBe(0);
  expect(
    await shown.locator('[data-screen="roadmap-results"] [style]:not(.meter__fill)').count(),
    `${at3} draws a private style`,
  ).toBe(0);
}

/** The page at `width` in `theme`, as the preview draws it: scored when `full`, else not yet. */
async function stateDrawn(
  at: At,
  width: number,
  theme: 'light' | 'dark',
  full: boolean,
): Promise<void> {
  const { browser, packet, app, session } = at;
  const at3 = `${String(width)} ${theme}${full ? ' scored' : ''}`;
  const side = await openSide(browser, packet, width, { app, session, colorScheme: theme });
  try {
    await answerMadeUp(side.context);
    if (full && TEN_YES !== undefined) {
      const answers = TEN_YES.answers;
      await side.context.route('**/api/b/*/questionnaire/get', async (route) => {
        await route.fulfill({ status: 200, json: harbourWith(answers) });
      });
    }
    await side.context.route(/\/portal\/[^/]+\//u, async (route) => {
      if (route.request().resourceType() !== 'document') return await route.fallback();
      const response = await route.fetch();
      const body = (await response.text()).replace('/src/main.tsx', `/@fs${ENTRY}`);
      return await route.fulfill({ response, body });
    });
    const address = new URL(addressOf(PAGE, MADE_UP_PARAMS) ?? '/', app).href;
    const shown = await load(side, packet, address);
    await shown.waitForSelector('[data-roadmap-mode="preview"]', { timeout: 10_000 });
    if (full) {
      expect(await shown.getAttribute('[data-roadmap-score]', 'data-roadmap-score'), at3).toBe(
        String(TEN_YES?.expected.overall),
      );
      expect(await shown.locator('[data-roadmap-stage]').count(), at3).toBe(8);
      expect(await shown.locator('[data-roadmap-category]').count(), at3).toBe(4);
    } else {
      expect(await shown.getAttribute('[data-roadmap-needed]', 'data-roadmap-needed'), at3).toBe(
        '24',
      );
    }
    await checkDrawn(shown, at3);
  } finally {
    await side.context.close();
  }
}

async function roadmapHarnessCapture(): Promise<void> {
  expect(TEN_YES).toBeDefined();
  const packet = readPacket();
  await fetchAssets(readAssets(), packet);
  const browser = await launchChromium(MODE);
  const { app, close } = await serveApp();
  try {
    const at = { browser, packet, app, session: madeUpSession(app, join(scratch, 'session')) };
    await bothStatesCaptured(at);
    for (const width of WIDTHS) {
      for (const theme of themesOf(packet)) {
        // oxlint-disable-next-line no-await-in-loop -- one page at a time
        await stateDrawn(at, width, theme === 'dark' ? 'dark' : 'light', false);
        // oxlint-disable-next-line no-await-in-loop -- one page at a time
        await stateDrawn(at, width, theme === 'dark' ? 'dark' : 'light', true);
      }
    }
  } finally {
    await browser.close();
    await close();
  }
}

describe('the Scaling Roadmap results page on the width-and-theme harness', () => {
  it(
    'captures the results as a preview, before and after all 24 are answered, in light and dark at 1480, 900 and 390',
    roadmapHarnessCapture,
    600_000,
  );
});
