// SPDX-License-Identifier: AGPL-3.0-only
//
// The notifications walk's steps (`notifications-walk-run.ts`, #4060): two made-up people in two
// browsers, a third on the team without access and a client's person in two more. Mia mentions
// Ada, replies to her, assigns to her and writes plainly, in a channel, a group chat, a direct
// message, a task and a subtask. Each must reach Ada's sidebar, bell and Notifications page
// without a reload, open the very message, and clear once she has seen it. Nothing of it may
// reach the other two. What is done and looked at stands in `notifications-walk-told.ts` and
// `notifications-walk-cases.ts`.

import type { Browser } from 'playwright';
import {
  accessLost,
  allAtOnce,
  closedThread,
  connectionCut,
  editedIn,
  widths,
} from './notifications-walk-cases.ts';
import { INBOX, signInAs } from './notifications-walk-hands.ts';
import { clientUnchanged, othersOnTheTeam } from './notifications-walk-others.ts';
import { inTurn, KINDS, stageFor, type Stage } from './notifications-walk-stage.ts';
import { assigned, everyWay, plain } from './notifications-walk-told.ts';
import type { WalkWorld } from './notifications-walk-world.ts';
import { must, type Walk } from './questionnaire-practice-form.ts';

async function signedIn({ ada, mia, zed, casey, web, world }: Stage): Promise<string> {
  await signInAs(ada, web, world.ada);
  await signInAs(mia, web, world.mia);
  await signInAs(zed, web, world.zed);
  await signInAs(casey, web, world.casey);
  await casey.locator('[data-client-frame]').waitFor();
  await inTurn([ada, zed], async (page) => {
    await page.goto(`${web}${INBOX}`);
    await page.getByText('Nothing is waiting on you.', { exact: true }).waitFor();
  });
  return 'Ada, Mia and Zed on the team, Casey as a client, each in a browser of their own; nothing waits for anybody';
}

export async function walkNotifications(
  browser: Browser,
  copy: { readonly web: string; readonly filled: WalkWorld },
  walk: Walk,
): Promise<void> {
  const stage = await stageFor(browser, copy, walk);
  const { ada, zed, casey, world, outside } = stage;
  const { step } = walk;
  await step('Everybody signs in', ada, async () => await signedIn(stage));
  await everyWay(stage);
  await step('An assignment goes once the task is opened', ada, async () => {
    await inTurn(['task', 'subtask'] as const, async (kind) => {
      await assigned(stage, world.places[kind]);
    });
    return 'a task and a subtask: the bell up by one, down on opening, the entry under Closed';
  });
  await step('A plain message is a dot and never an entry', ada, async () => {
    await inTurn(KINDS, async (kind) => {
      await plain(stage, world.places[kind]);
    });
    return 'in all five places, cleared in both her tabs by reading it in one; a task of others showed nothing';
  });
  await step(
    'A mention in a closed thread waits for the thread',
    ada,
    async () => await closedThread(stage),
  );
  await step('A name added by an edit tells once', ada, async () => await editedIn(stage));
  await step(
    'One of each, by filter, and all marked as read',
    ada,
    async () => await allAtOnce(stage),
  );
  await step(
    'The marks are right after a lost connection',
    ada,
    async () => await connectionCut(stage),
  );
  await step('The marks at three widths, light and dark', ada, async () => await widths(stage));
  await step('Lost access takes the entry and its count', ada, async () => await accessLost(stage));
  await step('The third person sees nothing', zed, async () => await othersOnTheTeam(stage));
  await step("A client's person sees no change", casey, async () => await clientUnchanged(stage));
  await step('The browsers stayed on this machine', ada, async () => {
    must(outside.length === 0, `the browsers asked for ${[...new Set(outside)].join(', ')}`);
    return await Promise.resolve('no browser asked another machine for anything');
  });
}
