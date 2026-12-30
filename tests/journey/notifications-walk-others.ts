// SPDX-License-Identifier: AGPL-3.0-only
//
// Who must see nothing of the notifications walk (`notifications-walk.ts`): Zed, on the team and
// in none of its places, and Casey, a client's person. Both had the app open while Mia wrote to
// Ada. Judged by their pages and by every answer the server gave them, and each empty find beside
// the same look at Ada, who was given all of it.

import type { Page } from 'playwright';
import { CSRF_HEADER, SESSION_HEADER } from '../../packages/core-wire/src/surface.ts';
import { personPath } from '../acceptance/drive.ts';
import { owed, rowOf, teamMark, type Heard, type Hearing } from './notifications-walk-hands.ts';
import { inTurn, KINDS, type Stage } from './notifications-walk-stage.ts';
import { must } from './questionnaire-practice-form.ts';

/** Which answers hold this run's tag, by their paths. */
export const holding = (heard: readonly Heard[], tag: string): readonly string[] => [
  ...new Set(heard.filter(({ text }) => text.includes(tag)).map(({ path }) => path)),
];

/** Zed had the app open all along, and was given nothing of it. */
export async function othersOnTheTeam({ zed, world, heard }: Stage): Promise<string> {
  must((await owed(zed)) === 0, "there is something on the third person's bell");
  must((await teamMark(zed)) === 'nothing', "there is a mark on the third person's Team tab");
  must((await zed.locator('.nt__row').count()) === 0, 'the third person has an entry');
  await inTurn(KINDS, async (kind) => {
    must((await rowOf(zed, world.places[kind]).count()) === 0, `the third person sees the ${kind}`);
  });
  must(
    !(await zed.locator('body').innerText()).includes(world.tag),
    'a name or title is on the page',
  );
  const answers = await heard.zed.all();
  const asked = answers.filter(
    ({ path, status }) => path.endsWith('/inbox/read') && status === 200,
  );
  must(asked.length > 0, 'the third person never read their inbox, so its silence proves nothing');
  const given = holding(answers, world.tag);
  must(given.length === 0, `the server gave the third person some of it: ${given.join(', ')}`);
  // The same look finds it where it belongs, so an empty find is a true one.
  must(
    holding(await heard.ada.all(), world.tag).length > 0,
    'the look finds nothing in any answer',
  );
  return `no entry, count, name or title, on the page or in any of ${String(answers.length)} answers`;
}

/** The staff's reads, asked on a person's own sign-in. */
const READS = ['/inbox/read', '/inbox/count', '/chat/conversations', '/task/unread'] as const;

async function askAs(page: Page, { session }: Hearing, path: string): Promise<Heard> {
  const headers = {
    'content-type': 'application/json',
    [CSRF_HEADER]: '1',
    [SESSION_HEADER]: session(),
  };
  const address = personPath('alpha', path);
  return await page.evaluate(
    async (ask) => {
      const got = await window.fetch(ask.address, {
        method: 'POST',
        headers: ask.headers,
        body: '{}',
      });
      return { path: ask.address, status: got.status, text: await got.text() };
    },
    { address, headers },
  );
}

/** The client's person sees their own page as before, and the server gives them nothing of it. */
export async function clientUnchanged({ casey, ada, world, heard }: Stage): Promise<string> {
  await casey.reload();
  await casey.locator('[data-client-frame]').waitFor();
  must((await casey.locator('[data-panel], .rail, .nt').count()) === 0, 'staff marks are drawn');
  must(!(await casey.locator('body').innerText()).includes(world.tag), 'staff words are drawn');
  await inTurn(READS, async (read) => {
    const staff = await askAs(ada, heard.ada, read);
    must(
      staff.status === 200,
      `${read} answered Ada ${String(staff.status)}, so it proves nothing`,
    );
    const client = await askAs(casey, heard.casey, read);
    // The inbox is anybody's own, and a client's is empty; the staff's reads are refused.
    const empty = client.status === 200 && read.startsWith('/inbox/');
    must(client.status >= 400 || empty, `${read} answered the client ${String(client.status)}`);
    if (read === '/inbox/count' && empty)
      must((JSON.parse(client.text) as { owed?: unknown }).owed === 0, 'the client has a count');
  });
  const given = holding(await heard.casey.all(), world.tag);
  must(given.length === 0, `the server gave the client some of it: ${given.join(', ')}`);
  return 'their own page as it was, no bell, no sidebar, and no staff word in any answer';
}
