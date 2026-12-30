// SPDX-License-Identifier: AGPL-3.0-only
//
// The notifications walk's browsers (`notifications-walk.ts`): one for each of the four people,
// able to reach this machine alone, and what each of three was answered.

import type { Browser, Page } from 'playwright';
import { heardBy, type Hearing } from './notifications-walk-hands.ts';
import type { Kind, WalkWorld } from './notifications-walk-world.ts';
import type { Walk } from './questionnaire-practice-form.ts';

export const VIEWPORT = { width: 1480, height: 900 };
export const KINDS: readonly Kind[] = [
  'channel',
  'group chat',
  'direct message',
  'task',
  'subtask',
];

/** One after the other: people do one thing at a time. */
export async function inTurn<T>(each: readonly T[], run: (one: T) => Promise<void>): Promise<void> {
  for (const one of each) {
    // eslint-disable-next-line no-await-in-loop -- in turn is the point
    await run(one);
  }
}

/** The people's browsers, and what each was answered. */
export interface Stage {
  readonly web: string;
  readonly world: WalkWorld;
  readonly walk: Walk;
  readonly ada: Page;
  readonly mia: Page;
  readonly zed: Page;
  readonly casey: Page;
  readonly heard: Readonly<Record<'ada' | 'zed' | 'casey', Hearing>>;
  /** What a browser asked of another machine; empty when none did. */
  readonly outside: readonly string[];
  /** Words nobody has written yet, with this run's tag in them. */
  readonly words: (about: string) => string;
}

/** A browser of its own that reaches this machine alone. */
async function openBrowser(browser: Browser, outside: string[]): Promise<Page> {
  const context = await browser.newContext({ viewport: VIEWPORT });
  context.setDefaultTimeout(15_000);
  await context.route(
    (url) => url.protocol.startsWith('http') && url.hostname !== '127.0.0.1',
    async (route) => {
      outside.push(new URL(route.request().url()).origin);
      await route.abort();
    },
  );
  return await context.newPage();
}

/** The browsers and the people in them. */
export async function stageFor(
  browser: Browser,
  copy: { readonly web: string; readonly filled: WalkWorld },
  walk: Walk,
): Promise<Stage> {
  const outside: string[] = [];
  const [ada, mia, zed, casey] = [
    await openBrowser(browser, outside),
    await openBrowser(browser, outside),
    await openBrowser(browser, outside),
    await openBrowser(browser, outside),
  ];
  let said = 0;
  return {
    web: copy.web,
    world: copy.filled,
    walk,
    ada,
    mia,
    zed,
    casey,
    heard: { ada: heardBy(ada), zed: heardBy(zed), casey: heardBy(casey) },
    outside,
    // The number ends in a stop, so no message's words are the beginning of another's.
    words: (about) => `${about} ${copy.filled.tag} ${String((said += 1))}.`,
  };
}
