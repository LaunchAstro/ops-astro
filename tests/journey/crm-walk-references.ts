// SPDX-License-Identifier: AGPL-3.0-only
//
// The client's own side of the client pages' walk (`crm-walk.ts`): Casey has the References page
// open with a note half saved while another file of theirs is finished and taken away elsewhere.

import type { Page, Route } from 'playwright';
import { BY_THE_READ, comesTo, shows, signInAs } from './crm-walk-hands.ts';
import type { Stage } from './crm-walk-stage.ts';
import { must } from './questionnaire-practice-form.ts';

const SAVES = '**/reference/annotate';

const fileOn = (page: Page, id: string) => page.locator(`[data-reference="${id}"]`);

/** The page follows the client's files (#4200), and a refresh neither drops nor sends a note. */
export async function ownReferences({ casey, web, world, words, walk }: Stage): Promise<string> {
  const mine = await world.sendFile();
  await signInAs(casey, web, world.casey);
  await casey.goto(`${web}/portal/${world.client.id}/brand-voice/references/`);
  const row = fileOn(casey, mine.id);
  const box = row.getByLabel('What you like');
  let sent = 0;
  const lose = async (route: Route): Promise<void> => {
    sent += 1;
    await route.abort();
  };
  await casey.route(SAVES, lose);
  const note = words('The hand-painted sign');
  await box.pressSequentially(note);
  await shows(row, 'Not saved', 'what the page says of the note', BY_THE_READ);
  const before = sent;
  const held = async (when: string): Promise<void> => {
    const now = await box.inputValue();
    must(now === note, `the note reads "${now}" ${when}`);
    must(sent === before, `the page sent the note by itself ${when}`);
  };

  const other = await world.sendFile();
  await shows(fileOn(casey, other.id), 'Ready', 'the file finished elsewhere', BY_THE_READ);
  await held('after a file was finished elsewhere');
  await walk.picture(casey);
  await other.remove();
  const left = async (): Promise<number> => await fileOn(casey, other.id).count();
  await comesTo(left, 0, 'rows of the file removed elsewhere', BY_THE_READ);
  await held('after a file was removed elsewhere');

  await casey.unroute(SAVES, lose);
  await row.getByRole('button', { name: 'Retry notes' }).click();
  await row.getByText('Not saved').first().waitFor({ state: 'detached' });
  return 'a file finished and one removed elsewhere show by the 30 second read; a note that could not be saved kept its words, was not sent by itself, and was saved by Retry notes';
}
