// SPDX-License-Identifier: AGPL-3.0-only
/// <reference lib="dom" />
//
// `atRest` hands back a page at rest, or fails with the name of the wait that
// did not end (#3849). The stand-in pages move on after their first transition
// or frame, as the app's do.

import { afterAll, beforeAll, expect, it } from 'vitest';
import type { Browser, Page } from 'playwright';
import { launchChromium } from '../support/chromium.ts';
import { atRest } from './at-rest.ts';
import { MODE } from './packet.ts';

let browser: Browser;

beforeAll(async () => {
  browser = await launchChromium(MODE);
}, 60_000);

afterAll(async () => {
  await browser.close();
});

/**
 * A page of one box in another, moved by `script`, which has them as `outer` and
 * `inner`, and the browser's own frames as `drawn`. With `clock`, the page has
 * the fixed clock, and its requestAnimationFrame is a timer at its shortest, as
 * when a busy machine draws late.
 */
async function moved(script: string, clock = false): Promise<Page> {
  const page = await browser.newPage();
  await page.setContent(
    '<!doctype html><style>div{height:10px;transition:height 200ms linear}</style>' +
      '<div id="outer"><div id="inner"></div></div>',
  );
  await page.evaluate('window.drawn = window.requestAnimationFrame.bind(window); undefined');
  if (clock) {
    await page.clock.setFixedTime(new Date('2026-12-24T00:00:00Z'));
    await page.evaluate('window.requestAnimationFrame = (run) => setTimeout(run, 0); undefined');
  }
  await page.evaluate(
    `{ const outer = document.querySelector('#outer'), inner = document.querySelector('#inner');
       outer.getBoundingClientRect(); ${script} }`,
  );
  return page;
}

/** Moves the inner box by one pixel in each of `frames` drawn frames, from 10. */
const steps = (frames: number): string =>
  `inner.style.transition = 'none'; let step = 0;
   const next = () => { step += 1; inner.style.height = String(10 + step) + 'px';
     if (step < ${String(frames)}) drawn(next); };
   drawn(next);`;

const innerHeight = async (page: Page): Promise<number | undefined> =>
  (await page.locator('#inner').boundingBox())?.height;

/** What `atRest` failed with, and how long it took. */
async function failure(page: Page): Promise<{ said: string; ms: number }> {
  const began = Date.now();
  const said = await atRest(page).then(() => 'came to rest', String);
  return { said, ms: Date.now() - began };
}

it('a paused transition fails by its element and property, within its limit', async () => {
  const page = await moved(
    `outer.style.height = '50px';
     for (const each of document.getAnimations()) each.pause();`,
  );
  const { said, ms } = await failure(page);
  expect(said).toContain('a transition did not end: div#outer, height within 5 s');
  expect(ms).toBeLessThan(10_000);
}, 30_000);

it('a frame that is never drawn fails by name, within its limit', async () => {
  const page = await moved('window.ResizeObserver = class { observe() {} disconnect() {} };');
  const { said, ms } = await failure(page);
  expect(said).toContain('no frame was drawn within 5 s');
  expect(ms).toBeLessThan(10_000);
}, 30_000);

it('a page that never comes to rest fails, and names what moved', async () => {
  const page = await moved(
    `inner.style.transition = 'none'; let step = 0;
     const next = () => { step += 1; inner.style.height = String(10 + step) + 'px'; drawn(next); };
     drawn(next);`,
  );
  const { said } = await failure(page);
  expect(said).toContain('the page did not come to rest within 5 s: ');
}, 30_000);

it("a child's transition that starts when its parent's ends is run out too", async () => {
  const page = await moved(
    `outer.addEventListener('transitionend', () => { inner.style.height = '90px'; }, { once: true });
     outer.style.height = '50px';`,
  );
  await atRest(page);
  expect(await innerHeight(page)).toBe(90);
}, 30_000);

it.each([false, true])(
  'a layout the page sets a step a frame is read at its last step, fixed clock %s',
  async (clock) => {
    const page = await moved(steps(20), clock);
    await atRest(page);
    expect(await innerHeight(page)).toBe(30);
  },
  30_000,
);
