// SPDX-License-Identifier: AGPL-3.0-only
//
// The client pages' walk (`crm-walk-run.ts`, #4202): Ada changes a client, its contact, its files
// and its onboarding, and Rae, signed in at the same time, sees each without a reload while a
// contact stands half typed.
//
// A private copy has no live service: its own stream carries the board and single tasks. So the
// onboarding, whose steps are tasks, shows at once, and the boards, the record, the contacts and
// the files show by the pages' 30 second read. "It shows nowhere" is never judged by waiting alone:
// the page has read again since, and that answer is looked at too.

import { setTimeout as pause } from 'node:timers/promises';
import type { Browser } from 'playwright';
import type { CommandName } from '../../packages/core-wire/src/index.ts';
import {
  AT_ONCE,
  boardOf,
  BY_THE_READ,
  changedSince,
  comesTo,
  holding,
  LEADS,
  mostReads,
  onboardingOf,
  recordOf,
  saveContact,
  saveIndustry,
  shows,
} from './crm-walk-hands.ts';
import { answerLost, cutOff, nothingToZed, rightTaken } from './crm-walk-losses.ts';
import { ownReferences } from './crm-walk-references.ts';
import { opened, stageFor, typedStands, type Stage } from './crm-walk-stage.ts';
import type { CrmWorld } from './crm-walk-world.ts';
import { must, type Walk } from './questionnaire-practice-form.ts';

/** `run` makes so many changes; Rae's pages ask `name` once for each beside their own read. */
async function counted(
  { rae }: Stage,
  name: CommandName,
  changes: number,
  run: () => Promise<void>,
): Promise<string> {
  const [before, since] = [rae.asked(name), Date.now()];
  await run();
  const reads = rae.asked(name) - before;
  const most = mostReads((Date.now() - since) / 1000, changes);
  must(reads <= most, `${name} was asked ${String(reads)} times, not ${String(most)} at most`);
  return `${name} ${String(reads)} of at most ${String(most)}`;
}

/** A new name for a client's contact, and one for a lead's, each on its board. */
async function boards(stage: Stage): Promise<string> {
  const { ada, board, web, world, words } = stage;
  const { client, contact, lead, leadContact } = world;
  const name = words('Casey renamed');
  const first = await counted(stage, 'client.board', 1, async () => {
    await saveContact(ada, contact, 'name', name);
    const cell = boardOf(board).locator(`[data-row="${client.id}"] [data-key="contact"]`);
    await shows(cell, name, "the client's row", BY_THE_READ);
  });
  await typedStands(stage, "after a change to the client's contact");
  await stage.walk.picture(board);
  await board.goto(`${web}${LEADS}`);
  const row = board.locator('.leads__table tbody tr', { hasText: lead.name });
  await row.waitFor();
  const other = words('Lee renamed');
  await ada.goto(`${web}/clients/?client=${lead.id}&view=card`);
  const second = await counted(stage, 'client.board', 1, async () => {
    await saveContact(ada, leadContact, 'name', other);
    await shows(row, other, "the lead's row", BY_THE_READ);
  });
  await ada.goto(`${web}/clients/?client=${client.id}&view=card`);
  return `on Clients and on Leads by the 30 second read; ${first}, then ${second}`;
}

/** The record's own fact, and the very contact Rae is typing in. */
async function recordAndContact(stage: Stage): Promise<string> {
  const { ada, card, world, words } = stage;
  const { client, contact } = world;
  const [industry, role] = [words('Baking'), words('Head baker')];
  const reads = await counted(stage, 'record.get', 2, async () => {
    await saveIndustry(ada, client, industry);
    await saveContact(ada, contact, 'role', role);
    const fact = recordOf(card, client).locator('[data-field="industry"]').first();
    await shows(fact, industry, "the client's industry", BY_THE_READ);
    await shows(changedSince(card, contact), role, "the contact's new role", BY_THE_READ);
  });
  await typedStands(stage, 'after the same contact was saved by somebody else');
  return `the industry, and the contact's new role under the boxes still open; ${reads}`;
}

/** The client's file comes, is written about and goes. */
async function files(stage: Stage): Promise<string> {
  const { card, world, words } = stage;
  const list = recordOf(card, world.client).locator('[data-record-references]');
  const reads = await counted(stage, 'reference.list', 3, async () => {
    const file = await world.sendFile();
    const row = list.locator(`[data-reference="${file.id}"]`);
    await shows(row, 'Ready', "the client's new file", BY_THE_READ);
    const note = words('The colours');
    await file.note(note);
    await shows(row, note, "the client's note", BY_THE_READ);
    await stage.walk.picture(card);
    await file.remove();
    await comesTo(async () => await row.count(), 0, 'rows of the removed file', BY_THE_READ);
  });
  await typedStands(stage, 'after a file came and went');
  return `a file, its note and its removal, by the 30 second read; ${reads}`;
}

const resultOf = ({ onboarding }: Stage, key: string) =>
  onboardingOf(onboarding).locator(`[data-step="${key}"] [data-step-result]`);

/** A step's result, on the live stream, with one read and no other. */
async function onboardingStep(stage: Stage): Promise<string> {
  const { rae, world, words } = stage;
  const result = words('The welcome email is written');
  const before = rae.asked('onboarding.read');
  await world.stepDone('welcome-email', result);
  await shows(resultOf(stage, 'welcome-email'), result, "the step's result", AT_ONCE);
  // Whatever else the change would set off has had its time.
  await pause(4000);
  const reads = rae.asked('onboarding.read') - before;
  must(reads === 1, `one change made the page read ${String(reads)} times`);
  await typedStands(stage, 'after an onboarding step was done');
  return 'the result at once, by the live stream, with exactly one read';
}

/** Written and rolled back: no page asks for it, and no answer holds it. */
async function rolledBack(stage: Stage): Promise<string> {
  const { card, board, onboarding, rae, world, words } = stage;
  // The page asks before it draws, so an answer on its way is let in first.
  await pause(1000);
  const never = words('Never was');
  const steps = rae.asked('onboarding.read');
  const [record, clients] = [rae.asked('record.get'), rae.asked('client.board')];
  await world.rolledBack(never);
  const readAgain = async (): Promise<boolean> =>
    await Promise.resolve(rae.asked('record.get') > record && rae.asked('client.board') > clients);
  await comesTo(readAgain, true, 'the pages read again', BY_THE_READ);
  await pause(1000);
  must(rae.asked('onboarding.read') === steps, 'a change rolled back made the onboarding read');
  for (const page of [card, board, onboarding]) {
    // eslint-disable-next-line no-await-in-loop -- one page after the other
    must(!(await page.locator('body').innerText()).includes(never), 'it is on a page');
  }
  const given = holding(await rae.heard(), never);
  must(given.length === 0, `the server gave it: ${given.join(', ')}`);
  await typedStands(stage, 'after a change was rolled back');
  return 'the onboarding did not read; the record and the board read again and held nothing of it';
}

/** Stands where the first step puts its own look, so a walk that skipped that step fails. */
async function neverOpened(): Promise<void> {
  await Promise.reject(new Error('the pages were never opened'));
}

/** The last step: the right is taken, and the pages are still the ones first loaded. */
async function end(stage: Stage, still: () => Promise<void>): Promise<string> {
  const said = await rightTaken(stage);
  await still();
  must(stage.outside.length === 0, `the browsers asked for ${stage.outside.join(', ')}`);
  return `${said}; the record and the onboarding were never loaded again since the first step`;
}

export async function walkCrm(
  browser: Browser,
  copy: { readonly web: string; readonly filled: CrmWorld },
  walk: Walk,
): Promise<void> {
  const stage = await stageFor(browser, copy, walk);
  const { ada, card, board, onboarding, zed, casey } = stage;
  let still = neverOpened;
  await walk.step('Two people have the same client open, and one is typing', card, async () => {
    still = await opened(stage);
    return 'Rae has the record, the boards and the onboarding open; Zed, who reaches another client alone, has the board';
  });
  await walk.step('A change shows on the boards', board, async () => await boards(stage));
  await walk.step(
    'A change shows on the record and in its contacts',
    card,
    async () => await recordAndContact(stage),
  );
  await walk.step("A change shows in the client's files", card, async () => await files(stage));
  await walk.step(
    "The client's own References page follows too, and a note stays",
    casey,
    async () => await ownReferences(stage),
  );
  await walk.step(
    'A change shows in the onboarding',
    onboarding,
    async () => await onboardingStep(stage),
  );
  await walk.step('A change rolled back shows nowhere', card, async () => await rolledBack(stage));
  await walk.step(
    'What is typed stands through a lost connection, and what was missed is there',
    card,
    async () => await cutOff(stage),
  );
  await walk.step(
    'A save whose answer was lost is made once',
    ada,
    async () => await answerLost(stage),
  );
  await walk.step(
    'Somebody who reaches another client alone is told nothing',
    zed,
    async () => await nothingToZed(stage),
  );
  await walk.step('A right taken away ends the reads', card, async () => await end(stage, still));
}
