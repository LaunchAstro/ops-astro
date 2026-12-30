// SPDX-License-Identifier: AGPL-3.0-only
//
// What a person does and sees on a client's pages in the walk (`crm-walk.ts`), and what their
// browser asked the server and was answered. Everything goes through the page, as a person's own
// hands and eyes would.

import type { BrowserContext, Locator, Page, Request } from 'playwright';
import type { CommandName } from '../../packages/core-wire/src/index.ts';
import { pathOf } from '../../packages/core-wire/src/surface.ts';
import type { Named } from './crm-walk-world.ts';
import { must } from './questionnaire-practice-form.ts';
import { until, type SignIn } from './questionnaire-practice-sign-in.ts';

/** How long a change on the live stream may take to show. */
export const AT_ONCE = 15;
/** How long one may take that a page finds by its 30 second read. */
export const BY_THE_READ = 45;

export const BOARD = '/clients/';
export const LEADS = '/clients/leads/';
export const cardAt = ({ id }: Named): string => `/clients/?client=${id}&view=card`;
export const onboardingAt = ({ id }: Named): string => `/onboarding/?client=${id}`;

/** One answer the server gave, kept as text. */
export interface Heard {
  readonly path: string;
  readonly status: number;
  readonly text: string;
}

/** Which answers hold a word, by their paths. */
export const holding = (heard: readonly Heard[], word: string): readonly string[] => [
  ...new Set(heard.filter(({ text }) => text.includes(word)).map(({ path }) => path)),
];

/** What a page may ask within `seconds`: once for each change, and its 30 second read. */
export const mostReads = (seconds: number, changes: number): number =>
  changes + Math.floor(seconds / 30) + 1;

/** Every command one browser sent and what it was answered; the live stream has no end. */
export class Ears {
  readonly #asked: { readonly path: string; readonly body: string }[] = [];
  readonly #answers: Promise<Heard | null>[] = [];

  constructor(context: BrowserContext) {
    context.on('request', (request) => {
      if (request.method() !== 'POST') return;
      this.#asked.push({ path: new URL(request.url()).pathname, body: request.postData() ?? '' });
    });
    context.on('response', (response) => {
      const { pathname } = new URL(response.url());
      if (!pathname.startsWith('/api/')) return;
      if ((response.headers()['content-type'] ?? '').includes('event-stream')) return;
      this.#answers.push(
        response.text().then(
          (text) => ({ path: pathname, status: response.status(), text }),
          // A page that was left takes its unread answers with it.
          () => null,
        ),
      );
    });
  }

  /** How often this browser has sent the command so far; with `about`, only where it names that. */
  asked(name: CommandName, about = ''): number {
    return this.#asked.filter(
      ({ path, body }) => path.endsWith(pathOf(name)) && body.includes(about),
    ).length;
  }

  /** The answers so far, or those after the first `from`. */
  async heard(from = 0): Promise<readonly Heard[]> {
    return (await Promise.all(this.#answers.slice(from))).filter((one) => one !== null);
  }

  get answers(): number {
    return this.#answers.length;
  }
}

export async function signInAs(page: Page, web: string, who: SignIn): Promise<void> {
  await page.goto(`${web}/sign-in`);
  await page.fill('#signin-email', who.email);
  await page.fill('#signin-password', who.password);
  await page.click('form.signin__form button[type="submit"]');
  await page.waitForFunction(() => window.location.pathname !== '/sign-in');
}

/** Another tab of the same sign-in, which is kept per tab: opened from the first. */
export async function tabFrom(page: Page, address: string): Promise<Page> {
  const opened = page.context().waitForEvent('page');
  await page.evaluate((url) => void window.open(url), address);
  return await opened;
}

/** Wait until `look` gives `wanted`; if it never does, say what was there. */
export async function comesTo<T>(
  look: () => Promise<T>,
  wanted: T,
  what: string,
  seconds: number,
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

/** The words of the first match, or nothing while there is none. */
export const wordsOf = async (at: Locator): Promise<string> =>
  (await at.count()) === 0 ? '' : (await at.first().innerText()).trim();

export const shows = async (
  at: Locator,
  words: string,
  what: string,
  seconds: number,
): Promise<void> =>
  await comesTo(async () => (await wordsOf(at)).includes(words), true, what, seconds);

export const recordOf = (page: Page, client: Named): Locator =>
  page.locator(`[data-client-record="${client.id}"]`);

export const boardOf = (page: Page): Locator => page.locator('[data-client-board]');
export const onboardingOf = (page: Page): Locator => page.locator('[data-onboarding]');

/** A page's own read was refused, or did not arrive, and it says so in place of what it drew. */
export const saysSo = async (
  at: Locator,
  outcome: 'denied' | 'unavailable',
  seconds: number,
): Promise<void> =>
  await at.locator(`> .readstate[data-outcome="${outcome}"]`).waitFor({ timeout: seconds * 1000 });

const cardOf = (page: Page, contact: Named): Locator =>
  page.locator(`article[data-contact="${contact.id}"]`);

export type ContactBox = 'name' | 'role' | 'how_to_reach';

export const boxOf = (page: Page, contact: Named, box: ContactBox): Locator =>
  page.locator(`[id="contact-${contact.id}-${box}"]`);

/** What the page says of a contact somebody else saved, under the boxes still open. */
export const changedSince = (page: Page, contact: Named): Locator =>
  cardOf(page, contact).locator('[data-contact-changed]');

/** Open the contact's boxes on the open card. */
export async function editContact(page: Page, contact: Named): Promise<void> {
  const chip = page.locator(`[data-contact-chip="${contact.id}"]`);
  // A press on the open contact's chip would close it.
  if ((await chip.getAttribute('aria-pressed')) !== 'true') await chip.click();
  await cardOf(page, contact).locator('[data-contact-edit]').click();
  await boxOf(page, contact, 'name').waitFor();
}

export const pressDone = async (page: Page, contact: Named): Promise<void> =>
  await cardOf(page, contact).locator('[data-contact-done]').click();

export const boxesClosed = async (page: Page, contact: Named): Promise<void> =>
  await boxOf(page, contact, 'name').waitFor({ state: 'detached' });

/** Change one line of the contact and save it. */
export async function saveContact(
  page: Page,
  contact: Named,
  box: ContactBox,
  words: string,
): Promise<void> {
  await editContact(page, contact);
  await boxOf(page, contact, box).fill(words);
  await pressDone(page, contact);
  await boxesClosed(page, contact);
}

/** Change the client's industry with the pencil and save it. */
export async function saveIndustry(page: Page, client: Named, words: string): Promise<void> {
  const record = recordOf(page, client);
  // The pencil shows while its row is pointed at.
  await record.locator('.clcard__id').hover();
  await record.locator('.clcard__acts button').click();
  await record.locator('#client-field-industry').fill(words);
  await record.locator('[data-editing] button[type="submit"]').click();
  await record.locator('[data-client-edit]').waitFor({ state: 'detached' });
}

/** Mark the page as it stands; the answer fails if it was loaded again since. */
export async function withoutReload(page: Page): Promise<() => Promise<void>> {
  await page.evaluate(() => {
    document.documentElement.dataset['walkLoaded'] = 'once';
  });
  return async () => {
    const same = await page.evaluate(
      () => document.documentElement.dataset['walkLoaded'] === 'once',
    );
    must(same, 'the page was loaded again on the way');
  };
}

/** The operation a sent change names, which one intent keeps however often it is pressed. */
export const operationOf = (request: Request): unknown =>
  (request.postDataJSON() as { readonly operationId?: unknown } | null)?.operationId;
