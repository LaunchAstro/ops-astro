// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
//
// #4191: a teammate's face in the strip says their name once, why they are away,
// and their connection where it is known, whether it opens a conversation or not.
// Read as assistive technology reads it: what is hidden is skipped, and a named
// image or button speaks for everything inside it.

import { afterEach, expect, it, vi } from 'vitest';
import { STAFF_PROFILES, type StaffProfile } from '../../packages/ui/src/index.ts';
import { Strip } from '../../packages/ui/src/surfaces/TeamStrip.tsx';
import { mount, type Mounted } from './mount.tsx';
import { person, unsaid } from './team-fixture.tsx';

let page: Mounted | undefined;
afterEach(async () => {
  await page?.unmount();
  page = undefined;
});

const profile = (personId: string, presence: StaffProfile['presence']): StaffProfile =>
  ({
    personId,
    actorId: `actor-${personId}`,
    name: 'Remy Hale',
    pronunciation: '',
    about: '',
    email: '',
    photo: 'data:image/jpeg;base64,AAAA',
    timeZone: null,
    ...(presence === undefined ? {} : { presence }),
  }) as StaffProfile;

/** What the tree under `node` says, in order. */
function said(node: Element): readonly string[] {
  if (node.getAttribute('aria-hidden') === 'true') return [];
  const name = node.getAttribute('aria-label');
  if (name !== null) return [`${node.getAttribute('role') ?? node.tagName.toLowerCase()}: ${name}`];
  return [...node.children].flatMap((child) => said(child));
}

const strip = async (
  teammate: ReturnType<typeof person>,
  presence: StaffProfile['presence'],
  talks: boolean,
): Promise<Element> => {
  const people = new Map([[teammate.personId, profile(teammate.personId, presence)]]);
  page = await mount(
    <STAFF_PROFILES.Provider value={{ you: null, people, refresh: vi.fn() }}>
      <Strip
        teammates={[teammate]}
        selected={null}
        unread={() => 0}
        onSelect={talks ? () => {} : null}
        work={null}
      />
    </STAFF_PROFILES.Provider>,
  );
  const face = page.find('.tmc__face');
  if (face === null) throw new Error('no face is drawn');
  return face;
};

const REMY = person('p-remy', 'Remy Hale');
const LUNCH = person('p-remy', 'Remy Hale', 'At lunch');

it.each([
  ['here and known', REMY, 'online', 'Remy Hale, Online'],
  ['here and unknown', REMY, undefined, 'Remy Hale'],
  ['away and known', LUNCH, 'offline', 'Remy Hale, away: At lunch, Offline'],
  ['away and unknown', LUNCH, undefined, 'Remy Hale, away: At lunch'],
  ['away, their connection too', LUNCH, 'away', 'Remy Hale, away: At lunch'],
  ['away without a reason', unsaid('p-remy', 'Remy Hale'), 'online', 'Remy Hale, away, Online'],
] as const)('%s: both faces say it once', async (_case, teammate, presence, words) => {
  const plain = await strip(teammate, presence, false);
  expect(said(plain)).toEqual([`img: ${words}`]);
  expect(plain.querySelector('.av')?.getAttribute('aria-hidden')).toBe('true');
  await page?.unmount();
  const opens = await strip(teammate, presence, true);
  expect(said(opens)).toEqual([`button: Message ${words}`]);
  expect(opens.querySelector('.av')?.getAttribute('aria-hidden')).toBe('true');
});

it('draws the photo, the initials, the dot and the words beside the face as before', async () => {
  const face = await strip(LUNCH, 'online', false);
  expect(face.querySelector('.av img')).not.toBeNull();
  expect(face.querySelector('.av')?.textContent).toContain('RH');
  expect(face.querySelector<HTMLElement>('.av')?.dataset['presence']).toBe('online');
  expect(page?.find('.tmc__n')?.textContent).toBe('Remy');
  expect(page?.find('.tmc__away')?.textContent).toBe('Away');
});
