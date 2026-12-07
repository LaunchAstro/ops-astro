// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment jsdom
//
// #2616 (#2596 option A) through the whole application: Tasks, then another
// page, then Tasks again draws the board at once, with no loading frame,
// while the board is read again behind it. The kept board belongs to the
// person and the grant that read it: signed out and in as someone else,
// nothing of it is drawn; and once any read of it is refused (the grant taken
// away), it is never drawn again, whatever became of the refused read: still
// on screen, superseded by the live channel's fallback (Sol S2607-5), or its
// page left before the refusal landed (Sol S2607-6).

import { act } from 'react';
import { afterEach, expect, it } from 'vitest';
import {
  ADA,
  CLIENT_A,
  TODO,
  cleanUp,
  lands,
  signedInAsAda,
  signOutThenInAsMia,
  watch,
} from './between-pages-support.tsx';

afterEach(cleanUp);

it('the frame watch keeps watching after it is read, so a later check sees a later frame', async () => {
  const { view } = await signedInAsAda('/inbox/');
  const seen = watch(view);
  expect(seen()).not.toContain('FORBIDDEN-LATER-FRAME');
  await act(() => {
    view.host.append(
      Object.assign(document.createElement('p'), { textContent: 'FORBIDDEN-LATER-FRAME' }),
    );
  });
  expect(seen()).toContain('FORBIDDEN-LATER-FRAME');
});

it('Tasks, the inbox, then Tasks draws the board at once with no loading frame', async () => {
  const { api, view, move } = await signedInAsAda();
  expect(view.text()).toContain(ADA);
  await move('/inbox/');
  await lands();
  expect(view.text()).not.toContain(ADA);

  api.state.board = 'hold';
  const seen = watch(view);
  await move('/projects/');
  // The board is read again and has not answered: the kept one is drawn meanwhile.
  expect(api.state.held).toBe(1);
  expect(view.text()).toContain(ADA);
  await lands();
  expect(view.text()).toContain(ADA);
  expect(seen()).not.toContain('Loading the board');
});

it('under StrictMode, Tasks come back to draws at once, and a refusal still ends the kept board', async () => {
  const { api, view, move } = await signedInAsAda('/projects/', true);
  expect(view.text()).toContain(ADA);
  await move('/inbox/');
  await lands();

  api.state.board = 'hold';
  const seen = watch(view);
  await move('/projects/');
  await lands();
  expect(view.text()).toContain(ADA);
  expect(seen()).not.toContain('Loading the board');

  api.state.board = 'refuse';
  await move('/inbox/');
  await lands();
  await move('/projects/');
  await lands();
  expect(api.state.refused).toBeGreaterThan(0);
  expect(api.state.refused).toBeLessThanOrEqual(6);
  expect(view.text()).not.toContain(ADA);
  const after = watch(view);
  await move('/inbox/');
  await lands();
  api.state.board = 'hold';
  await move('/projects/');
  await lands();
  expect(after()).not.toContain(ADA);
  expect(view.text()).toContain('Loading the board');
});

it('signed out and in as someone else, nothing of the first person is drawn', async () => {
  const { api, sessions, view, move } = await signedInAsAda();
  expect(view.text()).toContain(ADA);
  await move('/inbox/');
  await lands();

  const seen = watch(view);
  api.state.board = 'hold';
  await signOutThenInAsMia(view);
  expect(sessions.session?.email).toBe('mia@alpha.local');

  await move('/projects/');
  await lands();
  expect(api.state.held).toBeGreaterThan(0);
  expect(seen()).not.toContain(ADA);
  expect(view.text()).toContain('Loading the board');
});

it('grant taken away: once the board is refused, its kept answer is never drawn again', async () => {
  const { api, view, move } = await signedInAsAda();
  expect(view.text()).toContain(ADA);
  await move('/inbox/');
  await lands();

  api.state.board = 'refuse';
  await move('/projects/');
  await lands();
  expect(api.state.refused).toBeGreaterThan(0);
  expect(view.text()).not.toContain(ADA);
  // The refusal withdrew the board's vocabulary, which mounts the board again: it reads
  // again once, refused again, and stops there rather than reading in a loop.
  const refused = api.state.refused;
  await lands();
  expect(api.state.refused).toBe(refused);
  expect(refused).toBeLessThanOrEqual(3);

  const seen = watch(view);
  await move('/inbox/');
  await lands();
  api.state.board = 'hold';
  await move('/projects/');
  await lands();
  expect(seen()).not.toContain(ADA);
  expect(view.text()).toContain('Loading the board');
});

it('S2607-2: a client-scoped board come back to draws its kept rows at once', async () => {
  const scoped = `/projects/?board=none&client=${CLIENT_A.clientId}`;
  const { api, view, move } = await signedInAsAda(scoped);
  expect(view.text()).toContain(ADA);
  await move('/inbox/');
  await lands();
  api.state.board = 'hold';
  api.state.hold.add('/client/list');
  await move(scoped);
  expect(api.state.held).toBe(1);
  expect(view.text()).toContain(ADA);
});

it('S2607-3: My to-dos come back to draws its kept list at once', async () => {
  const { api, view, move } = await signedInAsAda('/todos');
  expect(view.text()).toContain(TODO);
  await move('/inbox/');
  await lands();
  api.state.hold.add('/client/list');
  api.state.hold.add('/person/list');
  api.state.hold.add('/task/todos');
  await move('/todos');
  expect(view.text()).toContain(TODO);
});
