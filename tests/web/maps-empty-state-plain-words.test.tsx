// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
//
// #2583, the Maps half (the owner's choice): an administrator who opens Maps with none yet reads
// in plain words what a map is for the team, never a developer's skill name.

import { expect, it } from 'vitest';
import { open, json, settle } from './mp-2-1-support.tsx';

const answer = (input: unknown): Response => {
  const path = String(input instanceof Request ? input.url : input);
  if (path.endsWith('/map/list')) return json({ ok: true, maps: [] });
  return json({ ok: true, personId: 'person-ada', businessKey: 'alpha', grants: [] });
};

it('an empty Maps page says what a map is in plain words', async () => {
  const page = await open('/projects/maps/', {
    fetch: (input) => Promise.resolve(answer(input)),
  });
  await settle();
  const empty = page.view.find('section[aria-label="Maps"]')?.textContent ?? '';
  expect(empty).toContain('No maps yet.');
  expect(empty).toContain(
    'A map lays out a bigger piece of work as tasks, in the order to do them.',
  );
  expect(empty.toLowerCase()).not.toContain('wayfinder');
  expect(empty.toLowerCase()).not.toContain('skill');
  expect(empty.toLowerCase()).not.toContain('ticket');
});
