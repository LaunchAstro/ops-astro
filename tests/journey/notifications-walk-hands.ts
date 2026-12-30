// SPDX-License-Identifier: AGPL-3.0-only
//
// What a person does and sees in the notifications walk (`notifications-walk.ts`): writing in a
// place, naming somebody, replying, and reading the bell, the sidebar and the Notifications page.
// Everything goes through the page, as a person's own hands and eyes would.

import type { Locator, Page, Response } from 'playwright';
import { SESSION_HEADER } from '../../packages/core-wire/src/surface.ts';
import type { Place, Someone } from './notifications-walk-world.ts';
import { must } from './questionnaire-practice-form.ts';
import { until } from './questionnaire-practice-sign-in.ts';
import { holdSecret } from './redact.ts';

/** How long a mark may take to reach somebody's open page. */
const ARRIVES = 15;

export const INBOX = '/me/notifications/';

/** A sidebar mark: nothing, a dot for something new, or how many mentions. */
export type Mark = 'nothing' | 'dot' | number;

/** The mark a name says, as a screen reader hears it after `called`. */
export function markIn(label: string, called: string): Mark {
  const said = label.slice(called.length);
  if (!label.startsWith(called) || said === '') return 'nothing';
  if (said === ', new messages') return 'dot';
  const count = /^, (\d+) mentions?$/u.exec(said)?.[1];
  if (count === undefined) throw new Error(`a mark nobody knows: "${label}"`);
  return Number(count);
}

/** The bell's figure, from the name of its tab: "Open Notifications, 2 unread". */
export const owedIn = (label: string): number => Number(/, (\d+) unread$/u.exec(label)?.[1] ?? 0);

export async function signInAs(page: Page, web: string, who: Someone): Promise<void> {
  await page.goto(`${web}/sign-in`);
  await page.fill('#signin-email', who.email);
  await page.fill('#signin-password', who.password);
  await page.click('form.signin__form button[type="submit"]');
  await page.waitForFunction(() => window.location.pathname !== '/sign-in');
}

const tab = (page: Page, id: 'notifs' | 'team'): Locator =>
  page.locator(`nav[aria-label="Side panels"] [data-panel="${id}"]`);

const labelOf = async (one: Locator): Promise<string> =>
  (await one.getAttribute('aria-label')) ?? '';

export const owed = async (page: Page): Promise<number> =>
  owedIn(await labelOf(tab(page, 'notifs')));

/** What the dock's Team tab says of every conversation together. */
export async function teamMark(page: Page): Promise<Mark> {
  const label = await labelOf(tab(page, 'team'));
  return markIn(label, `${label.startsWith('Close') ? 'Close' : 'Open'} Team`);
}

const TASKS = 'section[aria-label="Tasks with new messages"]';

/** The place's row in the sidebar; a task has one only while something waits in it. */
export const rowOf = (page: Page, place: Place): Locator =>
  place.face === 'chat'
    ? page.locator(`section[aria-label="Chat"] a[href$="conversation=${place.id}"]`)
    : page.locator(`${TASKS} a[href^="${place.address}#"]`);

/** The mark a person sees; where a screen reader would hear another, both, which is no mark at all. */
export async function markOf(
  page: Page,
  place: Place,
): Promise<Mark | `${string}, but heard ${string}`> {
  const row = rowOf(page, place);
  if ((await row.count()) === 0) return 'nothing';
  const heard = markIn((await labelOf(row)) || place.name, place.name);
  const number = row.locator('.cbadge');
  const drawn = (await number.count()) > 0 ? Number(await number.innerText()) : undefined;
  const seen = drawn ?? ((await row.locator('.newdot').count()) > 0 ? 'dot' : 'nothing');
  return seen === heard ? seen : `seen ${String(seen)}, but heard ${String(heard)}`;
}

/** Wait until `look` gives `wanted`; if it never does, say what was there. */
export async function comesTo<T>(
  look: () => Promise<T>,
  wanted: T,
  what: string,
  seconds: number = ARRIVES,
): Promise<void> {
  let last: T | undefined;
  try {
    await until(
      async () => {
        last = await look();
        return last === wanted;
      },
      what,
      seconds,
    );
  } catch (error) {
    throw new Error(`${what}: wanted ${String(wanted)}, there was ${String(last)}`, {
      cause: error,
    });
  }
}

export const marked = async (page: Page, place: Place, wanted: Mark, s?: number): Promise<void> =>
  await comesTo(async () => await markOf(page, place), wanted, `the ${place.kind}'s mark`, s);

export const bellAt = async (page: Page, wanted: number, seconds?: number): Promise<void> =>
  await comesTo(async () => await owed(page), wanted, 'the bell', seconds);

const box = (page: Page, place: Place, thread = false): Locator =>
  place.face === 'task'
    ? page.locator('[data-comments="section"]')
    : page.locator(thread ? '.chat-thread' : '.chat-main');

export async function openPlace(page: Page, web: string, place: Place): Promise<void> {
  await page.goto(`${web}${place.address}`);
  await box(page, place).locator('textarea').first().waitFor();
}

/** Type `@` and a name, and choose that person from the list. */
async function name(at: Locator, field: Locator, person: string): Promise<void> {
  await field.pressSequentially(` @${person}`);
  await at.getByRole('option', { name: new RegExp(`^@?${person}$`, 'u') }).click();
}

/** The message holding `words`, by its own line, so a reply is never its thread's first message. */
const messageWith = (at: Locator, place: Place, words: string): Locator =>
  at
    .locator(
      place.face === 'chat'
        ? '[data-message] p.msg__text'
        : '[data-comment-id] > .msg__body > p.card__body',
      { hasText: words },
    )
    .locator('xpath=ancestor::article[1]');

export const messageBy = (page: Page, place: Place, id: string, thread = false): Locator =>
  box(page, place, thread).locator(
    place.face === 'chat' ? `[data-message="${id}"]` : `[data-comment-id="${id}"]`,
  );

interface Said {
  readonly words: string;
  /** Somebody to name at the end of it. */
  readonly naming?: string | undefined;
  /** The message this replies to. */
  readonly under?: string | undefined;
}

/** Write in the place that is open, and send; answers the message's identifier. */
export async function write(page: Page, place: Place, said: Said): Promise<string> {
  const { words, naming, under } = said;
  if (under !== undefined) {
    if (place.face === 'chat') {
      await box(page, place).locator(`[data-thread-root="${under}"]`).click();
    } else {
      const acts = messageBy(page, place, under).locator('> .msg__body > .msg__acts');
      await acts.locator('[data-comment-act="reply"]').click();
      await page.locator('[data-comment="replying"]').waitFor();
    }
  }
  const at = box(page, place, under !== undefined);
  const form = at.locator('form').last();
  const field = form.locator('textarea');
  await field.pressSequentially(words);
  if (naming !== undefined) await name(form, field, naming);
  await form.locator('button[type="submit"]').click();
  const message = messageWith(at, place, words);
  await message.waitFor();
  const id = await message.getAttribute(place.face === 'chat' ? 'data-message' : 'data-comment-id');
  if (id === null) throw new Error('the message has no identifier');
  return id;
}

/** Edit one's own message on the open task: add words, and a name where one is given. */
export async function edit(page: Page, place: Place, id: string, said: Said): Promise<void> {
  const message = messageBy(page, place, id);
  await message.locator('> .msg__body > .msg__acts [data-comment-act="edit"]').click();
  const field = message.locator('textarea[data-comment-edit]');
  await field.press('End');
  await field.pressSequentially(` ${said.words}`);
  if (said.naming !== undefined) await name(message, field, said.naming);
  await field.press('Control+Enter');
  await messageWith(box(page, place), place, said.words).waitFor();
}

/** Give the open task to somebody, or to nobody. */
export async function assign(page: Page, person: string): Promise<void> {
  const field = page.getByRole('button', { name: 'Assignee', exact: true });
  await field.click();
  const exactly = page.locator('span', { hasText: new RegExp(`^${person}$`, 'u') });
  await page.locator('li[role="option"]', { has: exactly }).click();
  const chosen = field.locator('.sel__value');
  await comesTo(async () => (await chosen.innerText()).trim(), person, 'the assignee');
}

export type Filter = 'All' | 'Mentions' | 'Replies' | 'Assigned' | 'Unread in tasks';

const facet = (page: Page, filter: Filter): Locator =>
  page.locator('.inbox [aria-label="Show notifications"] button', { hasText: filter });

export const choose = async (page: Page, filter: Filter): Promise<void> =>
  await facet(page, filter).click();

/** The figure beside a filter; none is nought. */
export async function figureOf(page: Page, filter: Filter): Promise<number> {
  const figure = facet(page, filter).locator('.facet__num');
  return (await figure.count()) === 0 ? 0 : Number(await figure.innerText());
}

const ROW = 'a.nt__row';
const closed = (page: Page): Locator => page.locator('.inbox .nt__closed');

/** The rows drawn on the page that stand open, closed ones left out. */
export const openRows = (page: Page, ending = ''): Locator =>
  page.locator(`.inbox .nt__band ${ROW}${ending === '' ? '' : `[href$="${ending}"]`}`);

export const closedRows = (page: Page, ending: string): Locator =>
  closed(page).locator(`${ROW}[href$="${ending}"]`);

/** Whether the whole of a message is inside the window and nothing scrolled it away. */
export const inView = async (message: Locator): Promise<boolean> =>
  (await message.count()) > 0 &&
  (await message.first().evaluate((element) => {
    const { top, bottom } = element.getBoundingClientRect();
    return bottom > 0 && top < window.innerHeight && bottom - top > 0;
  }));

/** Mark the page as it stands; the answer fails if it was loaded again since. */
export async function withoutReload(page: Page): Promise<() => Promise<void>> {
  await page.evaluate(() => {
    document.documentElement.dataset['walkLoaded'] = 'once';
  });
  return async () => {
    const same = await page.evaluate(() => document.documentElement.dataset['walkLoaded']);
    must(same === 'once', 'the page was loaded again on the way');
  };
}

/** Everything the server answered this browser, kept as text; the live stream has no end. */
export function heardBy(page: Page): Hearing {
  const answers: Promise<Heard | null>[] = [];
  let session = '';
  page.context().on('response', (response: Response) => {
    const { pathname } = new URL(response.url());
    if (!pathname.startsWith('/api/')) return;
    session = response.request().headers()[SESSION_HEADER] ?? session;
    if ((response.headers()['content-type'] ?? '').includes('event-stream')) return;
    answers.push(
      response.text().then(
        (text) => ({ path: pathname, status: response.status(), text }),
        // A page that was left takes its unread answers with it.
        () => null,
      ),
    );
  });
  return {
    all: async () => (await Promise.all(answers)).filter((one) => one !== null),
    session: () => holdSecret(session),
  };
}

export interface Hearing {
  readonly all: () => Promise<readonly Heard[]>;
  /** Which of the browser's sign-ins the page speaks for, as its own requests say. */
  readonly session: () => string;
}

export interface Heard {
  readonly path: string;
  readonly status: number;
  readonly text: string;
}
