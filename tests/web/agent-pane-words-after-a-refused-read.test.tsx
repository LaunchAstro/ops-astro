// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment jsdom
//
// #2636, Sol's S2640-1: a refused read of the task retires every Agent pane
// write begun before it. A write still out when the read is refused draws
// nothing once it answers, whether the refused page was drawn before the
// answer came or React never drew it (the refusal, the late answer and the
// read again it starts all landing in one batch). Checked in every frame React
// commits. A write begun once the task is read again is said as before. A
// refusal of a read a newer one superseded counts too, though the page draws
// the newer answer.

import { act } from 'react';
import { afterEach, expect, it } from 'vitest';
import {
  api,
  onTheTask,
  PANE,
  paneText,
  TOP_UP_WAITS,
  topUp,
  unmountAll,
  waits,
} from './agent-pane-words-support.tsx';

afterEach(unmountAll);

/** Lets `n` promise jobs run, so a fetch and what follows its answer settle without React committing. */
const ticks = (n: number): Promise<void> =>
  n === 0 ? Promise.resolve() : Promise.resolve().then(async () => await ticks(n - 1));

it('a write still out when the refused page was drawn draws nothing once it answers, in any frame', async () => {
  const server = api();
  const { view, frames } = await onTheTask(server);
  await topUp(view);
  await view.click('[data-refresh="task"]');
  await server.release(true);
  expect(view.host.querySelector(PANE)).toBeNull();
  const refused = frames.length;
  // The top-up answers after the refusal; the reread it starts is answered.
  await server.answer(0, waits('awaiting_second'));
  await server.release();
  expect(view.text()).toContain('The stopped task');
  expect(paneText(view)).not.toContain(TOP_UP_WAITS);
  expect(frames.slice(refused).filter((frame) => frame.includes(TOP_UP_WAITS))).toEqual([]);
});

it('a write answered in the batch that refuses the task read draws nothing, in any frame', async () => {
  const server = api();
  const { view, frames } = await onTheTask(server);
  await topUp(view);
  const before = frames.length;
  await act(async () => {
    view.host.querySelector<HTMLButtonElement>('[data-refresh="task"]')?.click();
    await ticks(50);
    expect(server.waiting()).toBe(1);
    // The refusal is taken in, then the top-up answers, before React draws either.
    server.raw.release(true);
    await ticks(50);
    server.raw.answer(0, waits('awaiting_second'));
    await ticks(50);
  });
  await server.release();
  expect(view.text()).toContain('The stopped task');
  expect(frames.slice(before).filter((frame) => frame.includes(TOP_UP_WAITS))).toEqual([]);
});

it('a write begun after the refused read is answered again is still said', async () => {
  const server = api();
  const { view } = await onTheTask(server);
  await view.click('[data-refresh="task"]');
  await server.release(true);
  expect(view.host.querySelector(PANE)).toBeNull();
  await view.click('[data-refresh="task"]');
  await server.release();
  expect(view.host.querySelector(PANE)).not.toBeNull();
  await topUp(view);
  await server.answer(0, waits('awaiting_second'));
  await server.release();
  expect(paneText(view)).toContain(TOP_UP_WAITS);
});

it('words said before a refusal React never draws are not drawn after it, in any frame', async () => {
  const server = api();
  const { view, frames } = await onTheTask(server);
  await topUp(view);
  await server.answer(0, waits('awaiting_second'));
  await server.release();
  expect(paneText(view)).toContain(TOP_UP_WAITS);
  const before = frames.length;
  const refresh = (): void =>
    view.host.querySelector<HTMLButtonElement>('[data-refresh="task"]')?.click();
  await act(async () => {
    refresh();
    await ticks(50);
    // The read is refused and taken in, then read again and answered, before React draws either.
    server.raw.release(true);
    await ticks(50);
    refresh();
    await ticks(50);
    server.raw.release();
    await ticks(50);
  });
  await server.release();
  expect(view.text()).toContain('The stopped task');
  expect(frames.slice(before).filter((frame) => frame.includes(TOP_UP_WAITS))).toEqual([]);
});

it('a superseded task-read refusal retires pending pane words, in any frame', async () => {
  const server = api();
  const { view, frames } = await onTheTask(server);
  await topUp(view);
  // Two Refreshes: the newer read answers first, then the older one is refused.
  await view.click('[data-refresh="task"]');
  await view.click('[data-refresh="task"]');
  expect(server.waiting()).toBe(2);
  await act(async () => {
    server.raw.releaseAt(1);
    await ticks(50);
  });
  const before = frames.length;
  await act(async () => {
    server.raw.releaseAt(0, true);
    await ticks(50);
  });
  await server.answer(0, waits('awaiting_second'));
  await server.release();
  expect(view.text()).toContain('The stopped task');
  expect(frames.slice(before).filter((frame) => frame.includes(TOP_UP_WAITS))).toEqual([]);
});
