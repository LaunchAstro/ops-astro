// SPDX-License-Identifier: AGPL-3.0-only
//
// What is lost on the way in the client pages' walk (`crm-walk.ts`): a connection, an answer and a
// right. And what Zed, who reaches another client alone, must never be given.

import { setTimeout as pause } from 'node:timers/promises';
import type { Page, Route } from 'playwright';
import type { CommandName } from '../../packages/core-wire/src/index.ts';
import {
  AT_ONCE,
  BOARD,
  boardOf,
  boxesClosed,
  boxOf,
  BY_THE_READ,
  cardAt,
  changedSince,
  editContact,
  holding,
  onboardingAt,
  onboardingOf,
  operationOf,
  pressDone,
  recordOf,
  saveContact,
  saysSo,
  shows,
} from './crm-walk-hands.ts';
import { typedStands, type Stage } from './crm-walk-stage.ts';
import { must } from './questionnaire-practice-form.ts';

/** Rae's connection goes until a read has failed, and comes back; Ada works on meanwhile. */
export async function cutOff(stage: Stage): Promise<string> {
  const { ada, card, onboarding, rae, world, words } = stage;
  const { client, contact } = world;
  const [name, result] = [words('Casey while away'), words('The call was held')];
  const context = card.context();
  await context.setOffline(true);
  try {
    const answered = rae.answers;
    await saveContact(ada, contact, 'name', name);
    await world.stepDone('kickoff-call', result);
    // The failed read takes the card and its boxes away, and what was typed is held above it.
    await saysSo(recordOf(card, client), 'unavailable', BY_THE_READ);
    await stage.walk.picture(card);
    must(holding(await rae.heard(answered), name).length === 0, 'the connection was never cut');
  } finally {
    await context.setOffline(false);
  }
  await shows(changedSince(card, contact), name, 'the name saved meanwhile', BY_THE_READ);
  await typedStands(stage, 'after the connection came back');
  const step = onboardingOf(onboarding).locator('[data-step="kickoff-call"] [data-step-result]');
  await shows(step, result, 'the step done meanwhile', BY_THE_READ);
  // A page that could not join its stream tries again after half a minute; then all is as before.
  await pause(35_000);
  const next = words('The accounts are open');
  await world.stepDone('access-grant', next);
  const after = onboardingOf(onboarding).locator('[data-step="access-grant"] [data-step-result]');
  await shows(after, next, 'the step done after it', AT_ONCE);
  return 'the record said it could not be read, then drew again with the words as typed; the name and the step saved meanwhile were there, and the next step came within 15 seconds';
}

/** The first answer to Ada's save never comes back; the same press again finds it done. */
export async function answerLost({ ada, world, words }: Stage): Promise<string> {
  const { contact } = world;
  const before = await world.contactRevision();
  const operations: unknown[] = [];
  let saved = 0;
  const cut = async (route: Route): Promise<void> => {
    operations.push(operationOf(route.request()));
    if (operations.length > 1) {
      await route.fallback();
      return;
    }
    if ((await route.fetch()).ok()) saved += 1;
    await route.abort();
  };
  await ada.route('**/record/update', cut);
  const role = words('Owner');
  await editContact(ada, contact);
  await boxOf(ada, contact, 'role').fill(role);
  await pressDone(ada, contact);
  const notice = ada.locator('[data-client-contacts] > [role="alert"]');
  await notice.waitFor();
  must(saved === 1, 'the save was not made before its answer was lost');
  const kept = await boxOf(ada, contact, 'role').inputValue();
  must(kept === role, `the box holds "${kept}" after the answer was lost`);
  await pressDone(ada, contact);
  await boxesClosed(ada, contact);
  await ada.unroute('**/record/update', cut);
  must(operations.length === 2, `the save was sent ${String(operations.length)} times, not twice`);
  must(
    typeof operations[0] === 'string' && operations[0] === operations[1],
    'the second press was a new save',
  );
  const made = (await world.contactRevision()) - before;
  must(made === 1, `the contact was changed ${String(made)} times`);
  return 'sent twice as one operation, and the contact was changed once';
}

/** Zed's board was open all along; now the walked client's own addresses, too. */
export async function nothingToZed(stage: Stage): Promise<string> {
  const { rae, web, world, zed, zeds } = stage;
  const { client, other, tag } = world;
  await zed.goto(`${web}${cardAt(client)}`);
  await saysSo(recordOf(zed, client), 'denied', AT_ONCE);
  await zed.goto(`${web}${onboardingAt(client)}`);
  await saysSo(onboardingOf(zed), 'denied', AT_ONCE);
  await zed.goto(`${web}${BOARD}`);
  await boardOf(zed).locator(`[data-row="${other.id}"]`).waitFor();
  must(!(await zed.locator('body').innerText()).includes(tag), "another client's words are shown");
  const answers = await zeds.heard();
  const given = holding(answers, tag);
  must(given.length === 0, `the server gave some of it: ${given.join(', ')}`);
  // The same look finds each where it belongs, so an empty find is a true one.
  must(holding(answers, other.name).length > 0, 'the look finds nothing in any of these answers');
  must(holding(await rae.heard(), tag).length > 0, "the look finds nothing in Rae's either");
  return `their own client is on the board; the other's record and onboarding are refused, and none of ${String(answers.length)} answers holds a word of it`;
}

/** What the record's sections and the onboarding ask; once refused, none may be asked again. */
const ENDED: readonly CommandName[] = [
  'questionnaire.get',
  'reference.list',
  'task.todos',
  'onboarding.read',
];

async function refusedEverywhere({ card, board, onboarding, world }: Stage): Promise<void> {
  // A page finds it by its own read; the stream looks again every 30 seconds.
  const within = 2 * BY_THE_READ;
  await saysSo(recordOf(card, world.client), 'denied', within);
  await saysSo(onboardingOf(onboarding), 'denied', within);
  // Both boards are refused, and the one behind the open tab is hidden.
  const boards = board.locator('.readstate[data-outcome="denied"]:visible').first();
  await boards.waitFor({ timeout: within * 1000 });
}

const showsNone = async (page: Page, tag: string): Promise<boolean> =>
  !(await page.locator('body').innerText()).includes(tag);

/** Every right goes while all three pages stand open with a contact half typed. */
export async function rightTaken(stage: Stage): Promise<string> {
  const { card, board, onboarding, rae, world } = stage;
  const { client, contact, tag } = world;
  await typedStands(stage, 'before the right is taken away');
  await world.takeAway();
  // An answer given just before may still be on its way.
  await pause(1000);
  const taken = rae.answers;
  await refusedEverywhere(stage);
  for (const page of [card, board, onboarding]) {
    // eslint-disable-next-line no-await-in-loop -- one page after the other
    must(await showsNone(page, tag), 'a page still shows some of the client');
  }
  const boxes = await boxOf(card, contact, 'how_to_reach').count();
  must(boxes === 0, 'the boxes are still there to type in');
  const before = ENDED.map((name) => rae.asked(name, client.id));
  // Longer than the pages' own read, so one that goes on would have asked.
  await pause(35_000);
  const on = ENDED.filter((name, at) => rae.asked(name, client.id) !== before[at]);
  must(on.length === 0, `still asked after the refusal: ${on.join(', ')}`);
  const given = holding(await rae.heard(taken), tag);
  must(given.length === 0, `the server still gave some of it: ${given.join(', ')}`);
  return 'refused on all three pages, nothing of the client left on them, no answer holds a word of it, and the sections, tasks, files and onboarding are not asked again';
}
