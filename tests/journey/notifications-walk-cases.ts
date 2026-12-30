// SPDX-License-Identifier: AGPL-3.0-only
//
// The notifications walk's harder cases (`notifications-walk.ts`): a closed thread, a name added by
// an edit, one of each at once, a lost connection, three widths and lost access.
//
// "It stays as it was" is never judged by waiting alone: something else is written after, and
// once that has arrived the first is looked at again.

import type { Page } from 'playwright';
import {
  assign,
  bellAt,
  choose,
  comesTo,
  edit,
  figureOf,
  marked,
  messageBy,
  openPlace,
  openRows,
  owed,
  rowOf,
  teamMark,
  withoutReload,
  write,
  type Mark,
} from './notifications-walk-hands.ts';
import { inTurn, VIEWPORT, type Stage } from './notifications-walk-stage.ts';
import { adaBegan, andThen, inboxOf, readsDirect } from './notifications-walk-told.ts';
import type { Place } from './notifications-walk-world.ts';
import { must } from './questionnaire-practice-form.ts';

/** Reading a channel is not reading a closed thread in it. */
export async function closedThread(stage: Stage): Promise<string> {
  const { ada, mia, web, world, words } = stage;
  const place = world.places.channel;
  const root = await adaBegan(stage, place);
  await openPlace(ada, web, place);
  await openPlace(mia, web, place);
  const said = { words: words('In the thread'), under: root, naming: world.ada.name };
  const id = await write(mia, place, said);
  await marked(ada, place, 1);
  await andThen(stage);
  await marked(ada, place, 1);
  await bellAt(ada, 1);
  await ada.locator(`.chat-main [data-thread-root="${root}"]`).click();
  await messageBy(ada, place, id, true).waitFor();
  await marked(ada, place, 'nothing');
  await bellAt(ada, 0);
  await readsDirect(stage);
  return 'the number stood while the channel was open, and went when the thread was opened';
}

/** A name added by an edit tells the person once, and a second edit tells nobody. */
export async function editedIn(stage: Stage): Promise<string> {
  const { ada, mia, web, world, words } = stage;
  const place = world.places.task;
  await inboxOf(stage);
  await openPlace(mia, web, place);
  const id = await write(mia, place, { words: words('Forgot somebody') });
  await marked(ada, place, 'dot');
  await edit(mia, place, id, { words: words('so'), naming: world.ada.name });
  await marked(ada, place, 1);
  await bellAt(ada, 1);
  await edit(mia, place, id, { words: words('and more') });
  await andThen(stage);
  must((await owed(ada)) === 1, 'the second edit told her again');
  await openRows(ada, `#${id}`).first().click();
  await marked(ada, place, 'nothing');
  await bellAt(ada, 0);
  await readsDirect(stage);
  return 'one entry from the first edit, none from the second';
}

/** One of each waits: every filter counts what it lists, and one press closes the news alone. */
export async function allAtOnce(stage: Stage): Promise<string> {
  const { ada, mia, web, world, words } = stage;
  const { channel, task, subtask } = world.places;
  const crew = world.places['group chat'];
  const root = await adaBegan(stage, crew);
  await openPlace(mia, web, subtask);
  await assign(mia, 'Unassigned');
  await inboxOf(stage);
  await openPlace(mia, web, channel);
  await write(mia, channel, { words: words('One'), naming: world.ada.name });
  await openPlace(mia, web, crew);
  await write(mia, crew, { words: words('Two'), under: root });
  await openPlace(mia, web, subtask);
  await assign(mia, world.ada.name);
  await openPlace(mia, web, task);
  await write(mia, task, { words: words('Four') });
  await bellAt(ada, 3);
  await marked(ada, task, 'dot');
  await comesTo(async () => await teamMark(ada), 1, "the Team tab's mark");
  await inTurn(['Mentions', 'Replies', 'Assigned', 'Unread in tasks'] as const, async (filter) => {
    await choose(ada, filter);
    await comesTo(async () => await figureOf(ada, filter), 1, `the ${filter} figure`);
    await comesTo(async () => await openRows(ada).count(), 1, `rows under ${filter}`);
  });
  await stage.walk.picture(ada);
  await choose(ada, 'All');
  await ada.getByRole('button', { name: 'Mark all as read', exact: true }).click();
  await bellAt(ada, 0);
  await inTurn(['Mentions', 'Replies', 'Assigned'] as const, async (filter) => {
    await comesTo(async () => await figureOf(ada, filter), 0, `the ${filter} figure`);
  });
  await marked(ada, task, 'dot');
  await inTurn([task, crew, channel], async (place) => {
    await openPlace(ada, web, place);
    // The reply is unread until its thread opens.
    if (place === crew) await ada.locator(`.chat-main [data-thread-root="${root}"]`).click();
    await marked(ada, place, 'nothing');
  });
  return 'one under each filter, three on the bell, none after Mark all as read; the unread task stayed until it was opened';
}

const reaches = async (page: Page): Promise<boolean> =>
  await page.evaluate(async () => {
    try {
      await window.fetch('/__identity', { cache: 'no-store' });
      return true;
    } catch {
      return false;
    }
  });

/** Ada's connection goes and comes back: what she missed is there, and the next one arrives too. */
export async function connectionCut(stage: Stage): Promise<string> {
  const { ada, mia, web, world, words } = stage;
  const { channel, task } = world.places;
  await inboxOf(stage);
  await marked(ada, channel, 'nothing');
  const sameLoad = await withoutReload(ada);
  await ada.context().setOffline(true);
  try {
    must(!(await reaches(ada)), "the made-up outage did not cut Ada's connection");
    await openPlace(mia, web, channel);
    await write(mia, channel, { words: words('While away'), naming: world.ada.name });
    await openPlace(mia, web, task);
    await write(mia, task, { words: words('While away too') });
    must((await owed(ada)) === 0, 'news arrived over a connection that was cut');
  } finally {
    await ada.context().setOffline(false);
  }
  // The app looks again at once, and by itself within half a minute at the latest.
  await marked(ada, channel, 1, 40);
  await marked(ada, task, 'dot', 40);
  await bellAt(ada, 1, 40);
  await openPlace(mia, web, channel);
  await write(mia, channel, { words: words('Back again'), naming: world.ada.name });
  await marked(ada, channel, 2, 40);
  await bellAt(ada, 2, 40);
  await sameLoad();
  return 'a mention and a task message written while she was cut off, both marked after; the next mention arrived too, no reload';
}

const SIZES = [1480, 900, 390] as const;

/** The same marks at three widths, in both looks, and with the menu folded. */
export async function widths(stage: Stage): Promise<string> {
  const { ada, web, world, walk } = stage;
  const { channel, task } = world.places;
  const direct = world.places['direct message'];
  const waiting: readonly (readonly [Place, Mark])[] = [
    [channel, 2],
    [direct, 'dot'],
    [task, 'dot'],
  ];
  await andThen(stage);
  const at = async (width: number): Promise<void> => {
    await ada.setViewportSize({ width, height: VIEWPORT.height });
    await comesTo(async () => await teamMark(ada), 2, `the Team tab at ${String(width)}`);
    // The sidebar is a drawer from 900 pixels down.
    if (width <= 900) await ada.getByRole('button', { name: 'Open the menu', exact: true }).click();
    await inTurn(waiting, async ([place, mark]) => {
      await rowOf(ada, place).scrollIntoViewIfNeeded();
      must(await rowOf(ada, place).isVisible(), `no ${place.kind} at ${String(width)}`);
      await marked(ada, place, mark);
    });
    await walk.picture(ada);
    if (width <= 900) await ada.keyboard.press('Escape');
  };
  try {
    await inTurn(['light', 'dark'] as const, async (colorScheme) => {
      await ada.emulateMedia({ colorScheme });
      await inTurn(SIZES, at);
    });
  } finally {
    await ada.emulateMedia({ colorScheme: null });
    await ada.setViewportSize(VIEWPORT);
  }
  await ada.getByRole('button', { name: 'Collapse the menu', exact: true }).click();
  await rowOf(ada, channel).waitFor({ state: 'hidden' });
  must((await teamMark(ada)) === 2, 'the Team tab lost its mark with the menu folded');
  await walk.picture(ada);
  await ada.getByRole('button', { name: 'Expand the menu', exact: true }).click();
  await inTurn([channel, direct, task], async (place) => {
    await openPlace(ada, web, place);
    await marked(ada, place, 'nothing');
  });
  await bellAt(ada, 0);
  return `a number and two dots at ${SIZES.join(', ')} pixels, light and dark, and on the Team tab with the menu folded; the pictures are for a person's eye`;
}

/** Out of the group chat, the next read holds neither its entry nor its count. */
export async function accessLost(stage: Stage): Promise<string> {
  const { ada, mia, web, world, words } = stage;
  const place = world.places['group chat'];
  await inboxOf(stage);
  await openPlace(mia, web, place);
  const id = await write(mia, place, { words: words('Before you go'), naming: world.ada.name });
  await bellAt(ada, 1);
  await marked(ada, place, 1);
  await world.removeAda();
  await inboxOf(stage);
  await bellAt(ada, 0);
  must((await ada.locator(`.inbox a[href$="#${id}"]`).count()) === 0, 'the entry is still listed');
  await marked(ada, place, 'nothing');
  return 'taken out of the group chat, she has no entry, no count and no mark of it';
}
