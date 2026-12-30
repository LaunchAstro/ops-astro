// SPDX-License-Identifier: AGPL-3.0-only
//
// The client pages' walk's browsers (`crm-walk.ts`): Ada's with the client's record, Rae's with
// three tabs, Zed's and Casey's. Each reaches this machine alone. Rae's record and onboarding stand
// open from the first step to the last, and neither is loaded again.

import type { Browser, Page } from 'playwright';
import {
  BOARD,
  boardOf,
  boxOf,
  cardAt,
  comesTo,
  Ears,
  editContact,
  onboardingAt,
  onboardingOf,
  recordOf,
  signInAs,
  tabFrom,
  withoutReload,
} from './crm-walk-hands.ts';
import type { CrmWorld } from './crm-walk-world.ts';
import type { Walk } from './questionnaire-practice-form.ts';

const VIEWPORT = { width: 1480, height: 900 };

/** The people's browsers, and what Rae's and Zed's were answered. */
export interface Stage {
  readonly web: string;
  readonly world: CrmWorld;
  readonly walk: Walk;
  readonly ada: Page;
  /** Rae's tabs: the client's record, the boards and the client's onboarding. */
  readonly card: Page;
  readonly board: Page;
  readonly onboarding: Page;
  readonly zed: Page;
  /** The client's own person, who signs in for one step. */
  readonly casey: Page;
  readonly rae: Ears;
  readonly zeds: Ears;
  /** What a browser asked of another machine; empty when none did. */
  readonly outside: readonly string[];
  /** Words nobody has written yet, with this run's tag in them. */
  readonly words: (about: string) => string;
}

/** A browser of its own that reaches this machine alone. */
async function openBrowser(
  browser: Browser,
  outside: string[],
): Promise<{ readonly page: Page; readonly ears: Ears }> {
  const context = await browser.newContext({ viewport: VIEWPORT });
  context.setDefaultTimeout(15_000);
  // The development server's own socket: its page would load again once an outage closed it.
  await context.routeWebSocket(/./u, (socket) => {
    socket.connectToServer().onClose(() => null);
  });
  await context.route(
    (url) => url.protocol.startsWith('http') && url.hostname !== '127.0.0.1',
    async (route) => {
      outside.push(new URL(route.request().url()).origin);
      await route.abort();
    },
  );
  const ears = new Ears(context);
  return { page: await context.newPage(), ears };
}

export async function stageFor(
  browser: Browser,
  copy: { readonly web: string; readonly filled: CrmWorld },
  walk: Walk,
): Promise<Stage> {
  const { web, filled: world } = copy;
  const outside: string[] = [];
  const ada = await openBrowser(browser, outside);
  const rae = await openBrowser(browser, outside);
  const zed = await openBrowser(browser, outside);
  const casey = await openBrowser(browser, outside);
  await signInAs(ada.page, web, world.ada);
  await signInAs(rae.page, web, world.rae);
  await signInAs(zed.page, web, world.zed);
  let said = 0;
  return {
    web,
    world,
    walk,
    ada: ada.page,
    card: rae.page,
    board: await tabFrom(rae.page, `${web}${BOARD}`),
    onboarding: await tabFrom(rae.page, `${web}${onboardingAt(world.client)}`),
    zed: zed.page,
    casey: casey.page,
    rae: rae.ears,
    zeds: zed.ears,
    outside,
    // The number ends in a stop, so no words are the beginning of others.
    words: (about) => `${about} ${world.tag} ${String((said += 1))}.`,
  };
}

/** What Rae types into the contact and never saves. */
export const typedBy = ({ world }: Stage): string => `Ring after three ${world.tag}`;

/** Every page is open, and Rae has begun to type. */
export async function opened(stage: Stage): Promise<() => Promise<void>> {
  const { ada, card, board, onboarding, zed, web, world } = stage;
  const { client, contact, other } = world;
  await ada.goto(`${web}${cardAt(client)}`);
  await ada.locator(`[data-contact-chip="${contact.id}"]`).waitFor();
  await card.goto(`${web}${cardAt(client)}`);
  await editContact(card, contact);
  await boxOf(card, contact, 'how_to_reach').pressSequentially(typedBy(stage));
  // The files are drawn after the questionnaire's own read, so the page has settled.
  await recordOf(card, client).locator('[data-record-references]').waitFor();
  await boardOf(board).locator(`[data-row="${client.id}"]`).waitFor();
  await onboardingOf(onboarding).locator('[data-step]').first().waitFor();
  await zed.goto(`${web}${BOARD}`);
  await boardOf(zed).locator(`[data-row="${other.id}"]`).waitFor();
  const same = [await withoutReload(card), await withoutReload(onboarding)];
  return async () => {
    await Promise.all(same.map(async (one) => await one()));
  };
}

/** The words Rae typed are in their box, as they were left. */
export async function typedStands(stage: Stage, when: string): Promise<void> {
  const { card, world } = stage;
  const box = boxOf(card, world.contact, 'how_to_reach');
  const held = async (): Promise<string> =>
    (await box.count()) === 0 ? 'no box' : await box.inputValue();
  await comesTo(held, typedBy(stage), `what Rae typed, ${when}`, 5);
}
