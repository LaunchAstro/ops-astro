// SPDX-License-Identifier: AGPL-3.0-only
/// <reference lib="dom" />
/* oxlint-disable no-await-in-loop -- each reading follows the frame before it */
//
// A page read once it has come to rest (#3849): no transition running, and every
// element where it was for two drawn frames together. `settled` (boot.ts) runs
// out the transitions it finds and stops there; a page that measures its own
// layout moves after that.
//
// Each wait is timed here, outside the page, so one that never ends fails with
// its own name instead of running to the test's limit.
//
// `heldSlide` is the other half: one slide read on its way, with no clock.

import type { Page } from 'playwright';

/** Real time each wait is given. */
const WAIT_MS = 5000;

/** The page's answer, or a failure that names what was waited for. */
async function within<T>(answer: Promise<T>, failed: () => string | Promise<string>): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const late = Symbol('late');
  const limit = new Promise<typeof late>((resolve) => {
    timer = setTimeout(resolve, WAIT_MS, late);
  });
  const first = await Promise.race([answer, limit]).finally(() => {
    clearTimeout(timer);
  });
  if (first !== late) return first as T;
  // The page may still answer, or close first: nobody listens by then.
  answer.catch(() => {});
  throw new Error(`visual: ${await failed()} within ${String(WAIT_MS / 1000)} s`);
}

/** Runs in the page: each running transition as `element, property`. */
function runningTransitions(): string[] {
  return document
    .getAnimations()
    .filter((each) => each instanceof CSSTransition)
    .map((each) => {
      const target = each.effect instanceof KeyframeEffect ? each.effect.target : null;
      const id = target?.id ? `#${target.id}` : '';
      const classes = [...(target?.classList ?? [])].map((name) => `.${name}`).join('');
      return `${target?.localName ?? 'no element'}${id}${classes}, ${each.transitionProperty}`;
    });
}

/** Runs in the page: resolves with how many transitions ran, once each has ended or been cancelled. */
async function transitionsEnd(): Promise<number> {
  const running = document.getAnimations().filter((each) => each instanceof CSSTransition);
  await Promise.allSettled(running.map(async (each) => await each.finished));
  return running.length;
}

/**
 * Runs in the page: resolves after the browser's next drawn frame. The fixed
 * clock (`boot`) turns requestAnimationFrame into a timer, which a busy machine
 * runs several times before it draws; it leaves ResizeObserver alone, whose
 * first report comes with the next drawn frame. The message after it lets that
 * frame end. Both are kept on the window until then, so neither is cleared away
 * while it is waited for.
 */
async function drawnFrame(): Promise<void> {
  const kept = window as unknown as { visualFrame?: unknown };
  await new Promise<void>((resolve) => {
    const ended = new MessageChannel();
    const observer = new ResizeObserver(() => {
      observer.disconnect();
      ended.port2.postMessage(null);
    });
    kept.visualFrame = { ended, observer };
    ended.port1.addEventListener('message', () => {
      ended.port1.close();
      resolve();
    });
    ended.port1.start();
    observer.observe(document.documentElement);
  });
  delete kept.visualFrame;
}

/** Runs in the page: where every element is. One that a CSS animation moves may pulse for ever, so it is left out. */
function places(): string[] {
  const pulsing = new Set(
    document
      .getAnimations()
      .filter((each) => each instanceof CSSAnimation)
      .map((each) => (each.effect instanceof KeyframeEffect ? each.effect.target : null)),
  );
  return [...document.querySelectorAll('body *')]
    .filter((element) => !pulsing.has(element))
    .map((element) => {
      const { x, y, width, height } = element.getBoundingClientRect();
      return `${element.localName}.${element.classList.value} ${[x, y, width, height].join(' ')}`;
    });
}

const silent = (): string => 'the page did not answer';

/**
 * Runs in the page: once `selector`'s own style is next changed, how far down it stands a tenth of
 * the way into the slide that starts. The slide is held for the reading in the same moment, before
 * a frame can pass, and then goes on. Null when nothing slides.
 */
function holdNextSlide(selector: string): Promise<number | null> {
  const element = document.querySelector(selector);
  if (element === null) throw new Error(`no ${selector}`);
  return new Promise((resolve) => {
    const observer = new MutationObserver(() => {
      observer.disconnect();
      const slide = element
        .getAnimations()
        .find((each) => each instanceof CSSTransition && each.transitionProperty === 'transform');
      const length = Number(slide?.effect?.getComputedTiming().duration ?? 0);
      if (slide === undefined || length === 0) {
        resolve(null);
        return;
      }
      slide.pause();
      slide.currentTime = length / 10;
      resolve(element.getBoundingClientRect().top);
      slide.play();
    });
    observer.observe(element, { attributes: true, attributeFilter: ['style'] });
  });
}

/** The top of `selector` on its way, in the slide that a press of `door` starts; fails when it does not slide. */
export async function heldSlide(page: Page, selector: string, door: string): Promise<number> {
  // Asked first, so the page listens before the press.
  const held = page.evaluate(holdNextSlide, selector);
  held.catch(() => {});
  await page.click(door);
  const top = await within(held, () => `${selector} was not moved`);
  if (top === null) throw new Error(`visual: ${selector} was moved without a slide`);
  return top;
}

/** Whether anything ran or moved since `last`, over one drawn frame; and where everything is now. */
async function readAfterFrame(
  page: Page,
  last: readonly string[],
): Promise<{ still: boolean; moved: string; now: string[] }> {
  const ran = await within(page.evaluate(transitionsEnd), async () => {
    const running = await within(page.evaluate(runningTransitions), silent);
    return `a transition did not end: ${running.join('; ')}`;
  });
  await within(page.evaluate(drawnFrame), () => 'no frame was drawn');
  const now = await within(page.evaluate(places), silent);
  const moved = now.find((place, at) => place !== last[at]);
  return {
    still: ran === 0 && moved === undefined && now.length === last.length,
    moved: moved ?? 'transitions keep starting, or elements go',
    now,
  };
}

/** Resolves once the page is at rest; fails naming the wait that did not end. */
export async function atRest(page: Page): Promise<void> {
  const ends = Date.now() + WAIT_MS;
  let last: string[] = [];
  for (let quiet = 0; quiet < 2;) {
    const { still, moved, now } = await readAfterFrame(page, last);
    quiet = still ? quiet + 1 : 0;
    if (!still && Date.now() > ends)
      throw new Error(
        `visual: the page did not come to rest within ${String(WAIT_MS / 1000)} s: ${moved}`,
      );
    last = now;
  }
}
