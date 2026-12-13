// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment jsdom
//
// The dock's Clients panel in the mockup's look (DOCK.md section 2): each row
// shows the client's industry under its name, a search finds a client by
// industry as well as by name, the count line reads "n of m clients · n open"
// from the open tasks `client.list` counted for this reader, and each row has
// the mockup's three doors: Portal drawn disabled with a tooltip naming what
// brings it, Tasks the board filtered to that client, and Docs that client's
// own folder (`/docs/?client=<id>`).

import { afterEach, describe, expect, it } from 'vitest';
import type { ClientListResult } from '../../packages/core-wire/src/index.ts';
import { Book } from '../../apps/web/src/screens/Clients.tsx';
import { mount, type Mounted } from '../surfaces/mount.tsx';

const live: Mounted[] = [];
afterEach(async () => {
  for (const page of live.splice(0)) {
    // eslint-disable-next-line no-await-in-loop -- one act() scope at a time
    await page.unmount();
  }
});

type Entry = ClientListResult['clients'][number];

async function book(given: readonly Entry[]): Promise<Mounted> {
  const page = await mount(<Book clients={given} />);
  live.push(page);
  return page;
}

const names = (page: Mounted): string[] =>
  page.all('.clbook__row .clbook__name').map((each) => each.textContent ?? '');
const count = (page: Mounted): string => page.find('.clbook__count')?.textContent ?? '';
const search = async (page: Mounted, text: string): Promise<void> => {
  await page.type('.clbook__find input[type="search"]', text);
};

/** A team member's book: every client counted, one with no industry set. */
const TEAM: readonly Entry[] = [
  { clientId: 'c-harbour', name: 'Harbour Smiles', industry: 'Dental', open: 2 },
  { clientId: 'c-tide', name: 'Tide Physio', industry: 'Allied health', open: 3 },
  { clientId: 'c-quiet', name: 'Quiet Plumbing', industry: null, open: 0 },
];

describe('Clients panel rows show the industry line', () => {
  it('draws the industry under the name, and no line where none is set', async () => {
    const page = await book(TEAM);
    expect(names(page)).toEqual(['Harbour Smiles', 'Quiet Plumbing', 'Tide Physio']);
    const industries = page
      .all('.clbook__row')
      .map((row) => row.querySelector('.clbook__industry')?.textContent ?? null);
    expect(industries).toEqual(['Dental', null, 'Allied health']);
  });
});

describe('Clients panel search matches name or industry', () => {
  it('finds a client by its industry, whatever the case, and the count follows', async () => {
    const page = await book(TEAM);
    await search(page, 'dental');
    expect(names(page)).toEqual(['Harbour Smiles']);
    expect(count(page)).toBe('1 of 3 clients · 2 open');
    await search(page, 'PHYSIO');
    expect(names(page)).toEqual(['Tide Physio']);
  });
});

describe('Clients panel count line reads clients and open tasks from the read', () => {
  it('sums the open tasks across the clients shown', async () => {
    const page = await book(TEAM);
    expect(count(page)).toBe('3 of 3 clients · 5 open');
  });

  it('says no open count when the read counted no client, never "0 open"', async () => {
    const page = await book([
      { clientId: 'c-a', name: 'Acme Dental' },
      { clientId: 'c-b', name: 'Bay Yoga' },
    ]);
    expect(count(page)).toBe('2 of 2 clients');
  });

  it('says no open count when any client of the book is uncounted', async () => {
    const page = await book([...TEAM, { clientId: 'c-old', name: 'Older Answer Co' }]);
    expect(count(page)).toBe('4 of 4 clients');
  });

  it('counts nothing for a search that finds nothing', async () => {
    const page = await book(TEAM);
    await search(page, 'veterinary');
    expect(count(page)).toBe('0 of 3 clients · 0 open');
  });
});

describe("Clients panel row doors are the mockup's three", () => {
  it('Portal is disabled with its tooltip; Tasks and Docs are live doors', async () => {
    const page = await book(TEAM.slice(0, 1));
    const doors = page.all('.clbook__item .clbook__door');
    expect(doors.map((door) => door.tagName)).toEqual(['BUTTON', 'A', 'A']);
    const [portal, tasks] = doors;
    expect(portal?.hasAttribute('disabled')).toBe(true);
    expect(portal?.getAttribute('title')).toBe('Coming with the full client view');
    expect(tasks?.getAttribute('aria-label')).toBe("Open Tasks, Harbour Smiles's work");
    expect(tasks?.getAttribute('href')).toContain('/tasks/?');
  });

  it("the Docs door opens that client's own folder, and only that client's", async () => {
    const page = await book(TEAM);
    const docs = page.all('.clbook__item .clbook__door:last-child');
    const rows = names(page).map((name, at) => [name, docs[at]?.getAttribute('href')]);
    expect(rows).toEqual([
      ['Harbour Smiles', '/docs/?client=c-harbour'],
      ['Quiet Plumbing', '/docs/?client=c-quiet'],
      ['Tide Physio', '/docs/?client=c-tide'],
    ]);
    expect(docs[0]?.hasAttribute('disabled')).toBe(false);
    expect(docs[0]?.getAttribute('aria-label')).toBe("Open Docs, Harbour Smiles's folder");
    expect(docs[0]?.getAttribute('title')).toBe("Open Docs, Harbour Smiles's folder");
  });
});
