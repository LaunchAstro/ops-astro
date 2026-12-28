// SPDX-License-Identifier: AGPL-3.0-only
/// <reference lib="dom" />
//
// The split's conversation never stands over the page's bar (#3849, error B).
// The bar is 96.390625px tall and a task's height ends in any 64th of a pixel,
// but a page scrolls by whole pixels: at its end the split can stop up to half
// a pixel high, and a conversation as tall as the room left is pushed up with
// it. The shipped sheet is drawn around stand-in boxes with the sizes the page
// has at 1480 by 1000, scrolled to the end at each of the 64 fractions.

import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, expect, it } from 'vitest';
import type { Browser } from 'playwright';
import { launchChromium } from '../support/chromium.ts';
import { MODE } from './packet.ts';

const SHEET = readFileSync(
  new URL('../../apps/web/src/screens/task/task-split.css', import.meta.url),
  'utf8',
);
const BAR = 96.390625;

let browser: Browser;

beforeAll(async () => {
  browser = await launchChromium(MODE);
}, 60_000);

afterAll(async () => {
  await browser.close();
});

it('the conversation stays under the bar at the end of the scroll, whatever the task’s height', async () => {
  const page = await browser.newPage({ viewport: { width: 1480, height: 1000 } });
  await page.setContent(
    `<!doctype html><style>
      :root { --s-3: 12px; --s-4: 16px; --s-6: 32px; }
      * { box-sizing: border-box; }
      body { margin: 0; }
      .chrome { position: sticky; top: 0; height: ${String(BAR)}px; }
      .content { padding: 32px; }
      .head { height: 51px; }
      ${SHEET}
    </style>
    <div class="chrome"></div>
    <div class="content"><div class="head"></div>
      <div class="dsplit" style="--chat-w: 444px; --task-chrome-h: ${String(BAR)}px; --task-chat-top: ${String(BAR)}px">
        <section class="dsplit__task"></section><aside class="dsplit__chat"></aside>
      </div></div>`,
  );
  const out = await page.evaluate(() => {
    const [bar, task, chat] = ['.chrome', '.dsplit__task', '.dsplit__chat'].map((one) =>
      document.querySelector<HTMLElement>(one),
    );
    if (!bar || !task || !chat) throw new Error('The split was not drawn');
    return Array.from({ length: 64 }, (_, part) => {
      task.style.height = `${String(1200 + part / 64)}px`;
      window.scrollTo(0, document.documentElement.scrollHeight);
      return { part, over: bar.getBoundingClientRect().bottom - chat.getBoundingClientRect().top };
    }).filter(({ over }) => over !== 0);
  });
  // Neither over the bar nor short of it: held exactly at its lower edge.
  expect(out).toEqual([]);
});
