// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment jsdom
import { act } from 'react';
import { expect, it, vi } from 'vitest';
import { screenReady } from '../visual/boot.ts';
import { CLIENT_BOARD } from '../visual/made-up-client-board.ts';
import { json, open, silent } from './mp-2-1-support.tsx';

function held<T>() {
  let release!: (value: T) => void;
  const ready = new Promise<T>((resolve) => {
    release = resolve;
  });
  return { ready, release };
}

const chunk = vi.hoisted(() => held<void>());
const loaded = vi.hoisted(() => held<unknown>());

vi.mock('../../apps/web/src/client-views/client-screens.ts', async (original) => {
  await chunk.ready;
  const screens = original();
  loaded.release(screens);
  return await screens;
});

it('waits to capture Clients until the screen and its first board answer have drawn', async () => {
  const board = held<Response>();
  const { view } = await open('/clients/', {
    fetch: (url) => (String(url).endsWith('/client/board') ? board.ready : silent(url)),
  });
  view.host.id = 'app';
  expect(view.find('.topbar__default-title')?.textContent).toBe('Clients');
  expect(screenReady()).toBe(false);

  await act(async () => {
    chunk.release();
    await loaded.ready;
  });
  expect(view.find('[data-client-board]')).not.toBeNull();
  expect(screenReady()).toBe(false);

  await act(() => board.release(json(CLIENT_BOARD)));
  expect(view.find('.clientboard__name')).not.toBeNull();
  expect(screenReady()).toBe(true);
});

it('still captures an Inbox fixture that deliberately leaves its read unanswered', async () => {
  const { view } = await open('/inbox/');
  view.host.id = 'app';
  expect(view.find('[role="status"][data-outcome="loading"]')).not.toBeNull();
  expect(screenReady()).toBe(true);
});
