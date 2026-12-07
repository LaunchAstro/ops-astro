// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment jsdom
//
// #2616 with #2605 through the whole application: a person whose keys hold no
// `person:read` is not asked for the people list; My to-dos answers it with
// the refusal the server would give, made here, not by the server. That made
// refusal is not a server's, so it empties nothing kept: My to-dos come back
// to draws its kept list at once, as for a person who holds the key.

import { afterEach, expect, it } from 'vitest';
import { TODO, cleanUp, lands, signedInAsAda } from './between-pages-support.tsx';

afterEach(cleanUp);

/** Ada's keys: tasks and clients, but not the people list. */
const NO_PEOPLE_KEY = [
  { collection: 'task', action: 'read' },
  { collection: 'client', action: 'read' },
];

it('without the people key, My to-dos come back to draws its kept list at once', async () => {
  const { api, view, move } = await signedInAsAda('/todos', false, NO_PEOPLE_KEY);
  expect(view.text()).toContain(TODO);
  await move('/inbox/');
  await lands();
  expect(view.text()).not.toContain(TODO);

  api.state.hold.add('/task/todos');
  api.state.hold.add('/client/list');
  await move('/todos');
  // The to-dos are read again and have not answered: the kept list is drawn meanwhile.
  expect(view.text()).toContain(TODO);
  await lands();
  expect(view.text()).toContain(TODO);
});
