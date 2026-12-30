// SPDX-License-Identifier: AGPL-3.0-only
//
// The notifications walk's plain cases (`notifications-walk.ts`): each way of being told, in each
// place, an assignment, and a message that tells nobody. One of each at a time: it reaches the
// sidebar, the bell and the Notifications page without a reload, and clears once it is seen.

import type { Page } from 'playwright';
import {
  assign,
  bellAt,
  choose,
  closedRows,
  comesTo,
  figureOf,
  INBOX,
  inView,
  marked,
  messageBy,
  openPlace,
  openRows,
  owed,
  rowOf,
  withoutReload,
  write,
  type Filter,
} from './notifications-walk-hands.ts';
import { inTurn, KINDS, type Stage } from './notifications-walk-stage.ts';
import type { Place } from './notifications-walk-world.ts';
import { must } from './questionnaire-practice-form.ts';

export const inboxOf = async ({ ada, web }: Stage): Promise<void> => {
  await ada.goto(`${web}${INBOX}`);
  // The page draws one of the two: its list, or that nothing waits.
  await ada.locator('.inbox .nt, .inbox .empty').first().waitFor();
};

/** One way of being told, by one message. */
interface Way {
  readonly name: string;
  readonly filter: Filter;
  readonly says: string;
  /** The mark in the sidebar while it waits. */
  readonly mark: 1 | 'dot';
  /** What stands before it: the first message of the thread, where there is one. */
  readonly before?: (stage: Stage, place: Place) => Promise<string>;
  readonly naming: boolean;
}

/** Ada writes a message, for Mia to answer. */
export const adaBegan = async ({ ada, web, words }: Stage, place: Place): Promise<string> => {
  await openPlace(ada, web, place);
  return await write(ada, place, { words: words('Ada asks') });
};

/** Mia writes a message and Ada answers it, so Ada has written in the thread. */
const adaAnswered = async (stage: Stage, place: Place): Promise<string> => {
  const { ada, mia, web, words } = stage;
  await openPlace(mia, web, place);
  const root = await write(mia, place, { words: words('Mia asks') });
  await openPlace(ada, web, place);
  await messageBy(ada, place, root).waitFor();
  await write(ada, place, { words: words('Ada answers'), under: root });
  return root;
};

const WAYS: readonly Way[] = [
  {
    name: 'A mention',
    filter: 'Mentions',
    says: 'Mentioned you',
    mark: 1,
    naming: true,
  },
  {
    name: 'A reply under your message',
    filter: 'Replies',
    says: 'Replied in your thread',
    mark: 'dot',
    before: adaBegan,
    naming: false,
  },
  {
    name: 'A reply in a thread you wrote in',
    filter: 'Replies',
    says: 'Replied in your thread',
    mark: 'dot',
    before: adaAnswered,
    naming: false,
  },
  {
    name: 'A mention inside a reply',
    filter: 'Mentions',
    says: 'Mentioned you',
    mark: 1,
    before: adaBegan,
    naming: true,
  },
];

/** Told once, at every mark; the entry opens the message; seeing it clears every mark. */
async function toldOnce(stage: Stage, way: Way, place: Place): Promise<void> {
  const { ada, mia, web, words } = stage;
  const under = await way.before?.(stage, place);
  await inboxOf(stage);
  await marked(ada, place, 'nothing');
  await bellAt(ada, 0);
  const sameLoad = await withoutReload(ada);

  await openPlace(mia, web, place);
  const id = await write(mia, place, {
    words: words(way.name),
    under,
    naming: way.naming ? stage.world.ada.name : undefined,
  });
  await bellAt(ada, 1);
  await marked(ada, place, way.mark);
  await choose(ada, way.filter);
  await comesTo(async () => await figureOf(ada, way.filter), 1, `the ${way.filter} figure`);
  const entry = openRows(ada, `#${id}`);
  await comesTo(async () => await entry.count(), 1, 'entries about the message');
  must((await openRows(ada).count()) === 1, 'the filter shows more than the one entry');
  const says = await entry.innerText();
  must(says.includes(way.says), `the entry says "${says}", not "${way.says}"`);

  await entry.click();
  // A reply in Chat is in its thread, which must have opened with it.
  const message = messageBy(ada, place, id, under !== undefined);
  await message.waitFor();
  must(ada.url().endsWith(`#${id}`), 'the entry did not open the address of its message');
  await comesTo(async () => await inView(message), true, 'the message is on the screen');
  await bellAt(ada, 0);
  await marked(ada, place, 'nothing');
  await sameLoad();
}

export async function everyWay(stage: Stage): Promise<void> {
  await inTurn(WAYS, async (way) => {
    await stage.walk.step(`${way.name} is told once, opened and cleared`, stage.ada, async () => {
      await inTurn(KINDS, async (kind) => {
        try {
          await toldOnce(stage, way, stage.world.places[kind]);
        } catch (error) {
          throw new Error(`in the ${kind}: ${String(error)}`, { cause: error });
        }
      });
      return `in ${KINDS.join(', ')}: one entry, the bell up by one, the sidebar's ${way.mark === 1 ? 'number' : 'dot'}, the message itself opened, all clear again, no reload`;
    });
  });
}

/** Opening the task takes its assignment off the bell, and the entry stands under Closed. */
export async function assigned(stage: Stage, place: Place): Promise<void> {
  const { ada, mia, web, world } = stage;
  await inboxOf(stage);
  const sameLoad = await withoutReload(ada);
  await openPlace(mia, web, place);
  await assign(mia, world.ada.name);
  await bellAt(ada, 1);
  await choose(ada, 'Assigned');
  const entry = openRows(ada, place.address);
  await comesTo(async () => await entry.count(), 1, 'the assignment');
  must((await figureOf(ada, 'Assigned')) === 1, 'the Assigned figure is not one');
  await entry.click();
  await ada.locator('[data-comments="section"]').waitFor();
  await bellAt(ada, 0);
  await sameLoad();
  await inboxOf(stage);
  await choose(ada, 'Assigned');
  await comesTo(async () => await closedRows(ada, place.address).count(), 1, 'the closed entry');
}

/** A second tab of the same person, opened from the first and so signed in as it is. */
async function secondTab({ ada, web }: Stage): Promise<Page> {
  const opened = ada.context().waitForEvent('page');
  await ada.evaluate((address) => void window.open(address), `${web}${INBOX}`);
  const second = await opened;
  await second.locator('.inbox').waitFor();
  return second;
}

/** A plain message is a dot and never an entry; seen in one tab, it clears in the other. */
export async function plain(stage: Stage, place: Place): Promise<void> {
  const { ada, mia, web, world, words } = stage;
  await inboxOf(stage);
  const second = await secondTab(stage);
  try {
    // A task Ada has no part in is written in first: when the other arrives, it had its time.
    if (place.face === 'task') {
      await openPlace(mia, web, world.elsewhere);
      await write(mia, world.elsewhere, { words: words('Nobody told') });
    }
    await openPlace(mia, web, place);
    const id = await write(mia, place, { words: words('Just so you know') });
    await inTurn([ada, second], async (page) => {
      await marked(page, place, 'dot');
      must((await owed(page)) === 0, 'a plain message is on the bell');
    });
    must((await rowOf(ada, world.elsewhere).count()) === 0, 'a task of others is in the sidebar');
    must((await openRows(ada, `#${id}`).count()) === 0, 'a plain message is an entry');
    if (place.face === 'task') {
      await choose(ada, 'Unread in tasks');
      const row = openRows(ada, `#${id}`);
      await comesTo(async () => await row.count(), 1, 'the task under Unread in tasks');
      must((await row.innerText()).includes('1 new message'), 'it does not say how many are new');
    }
    const sameLoad = await withoutReload(second);
    await rowOf(ada, place).click();
    await comesTo(async () => await inView(messageBy(ada, place, id)), true, 'it is on the screen');
    await marked(ada, place, 'nothing');
    await marked(second, place, 'nothing');
    await sameLoad();
  } finally {
    await second.close();
  }
}

/** Mia writes plainly in the direct message and Ada's sidebar shows it: earlier news had its time. */
export async function andThen({ ada, mia, web, world, words }: Stage): Promise<void> {
  const direct = world.places['direct message'];
  await openPlace(mia, web, direct);
  await write(mia, direct, { words: words('By the way') });
  await marked(ada, direct, 'dot');
}

/** Ada reads the direct message, so the next step begins with nothing waiting. */
export async function readsDirect({ ada, web, world }: Stage): Promise<void> {
  const direct = world.places['direct message'];
  await openPlace(ada, web, direct);
  await marked(ada, direct, 'nothing');
}
