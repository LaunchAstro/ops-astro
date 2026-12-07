// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment jsdom
//
// #2616 with #2605 through the whole application: a person whose keys hold no
// `person:read` is not asked for the people list. That list is refused from
// the first render, so it is never pending, and the refusal made here, not by
// the server, empties nothing kept: My to-dos come back to draws its kept list
// in every frame React commits, as for a person who holds the key.

import { afterEach, expect, it } from 'vitest';
import { TODO, cleanUp, lands, signedInAsAda } from './between-pages-support.tsx';

afterEach(cleanUp);

/** Ada's keys: tasks and clients, but not the people list. */
const NO_PEOPLE_KEY = [
  { collection: 'task', action: 'read' },
  { collection: 'client', action: 'read' },
];

it('without the people key, every frame of My to-dos come back to draws its kept list', async () => {
  const { api, view, move, commits } = await signedInAsAda('/todos', false, NO_PEOPLE_KEY);
  expect(view.text()).toContain(TODO);
  await move('/inbox/');
  await lands();
  expect(view.text()).not.toContain(TODO);

  api.state.hold.add('/task/todos');
  api.state.hold.add('/client/list');
  const before = commits.length;
  await move('/todos');
  await lands();
  const back = commits.slice(before);
  expect(back.length).toBeGreaterThan(0);
  // The to-dos are read again and have not answered: each frame meanwhile draws the kept list.
  expect(back.filter((frame) => !frame.includes(TODO))).toEqual([]);
  expect(view.text()).toContain(TODO);
  // Asked once: the people list, not asked, moves nothing that would read the to-dos again.
  expect(api.state.holding.filter((url) => url.endsWith('/task/todos'))).toHaveLength(1);
});
