// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment jsdom
//
// #2636, found by its race attack: the words the task page holds for the Agent
// pane are the latest write's only. A pane's write still out when the page read
// again (Refresh, or any reread) answers late; by then a new pane may have sent
// a newer write. The late answer must not replace the newer write's words (a
// refusal, or no words for a top-up that went through) with its own. A write
// with nothing newer is still said, whatever reread came between, and a write
// answered after leaving the task draws nothing anywhere (a refused read:
// agent-pane-words-after-a-refused-read.test.tsx).

import { afterEach, expect, it } from 'vitest';
import {
  api,
  done,
  onTheTask,
  paneText,
  PANE,
  refused,
  REFUSED,
  TOP_UP_WAITS,
  topUp,
  unmountAll,
  waits,
} from './agent-pane-words-support.tsx';

afterEach(unmountAll);

it('a slow first top-up answering after a second, refused one, leaves the refusal said', async () => {
  const server = api();
  const { view } = await onTheTask(server);
  // The first top-up, still out when the page reads again.
  await topUp(view);
  expect(server.writes()).toBe(1);
  await view.click('[data-refresh="task"]');
  await server.release();
  expect(view.host.querySelector(PANE)).not.toBeNull();
  // A second top-up, from the pane the reread drew.
  await topUp(view);
  expect(server.writes()).toBe(2);
  await server.answer(1, refused);
  await server.release();
  expect(paneText(view)).toContain(REFUSED);
  // The slow first answer lands last.
  await server.answer(0, done);
  await server.release();
  expect(view.text()).toContain('The stopped task');
  expect(paneText(view)).toContain(REFUSED);
});

it('a slow first top-up waiting on a second person, answering after a second top-up that applied, draws no wait', async () => {
  const server = api();
  const { view } = await onTheTask(server);
  await topUp(view);
  await view.click('[data-refresh="task"]');
  await server.release();
  await topUp(view);
  await server.answer(1, done);
  await server.release();
  expect(paneText(view)).not.toContain(TOP_UP_WAITS);
  await server.answer(0, waits('awaiting_second'));
  await server.release();
  expect(view.text()).toContain('The stopped task');
  expect(paneText(view)).not.toContain(TOP_UP_WAITS);
});

it('a top-up answered after the person went to another task and back draws nothing', async () => {
  const server = api();
  const { view, go } = await onTheTask(server);
  await topUp(view);
  await go('/task/TSK-37');
  expect(view.text()).toContain('Another task');
  await go('/task/TSK-36');
  await server.release();
  expect(view.text()).toContain('The stopped task');
  await server.answer(0, waits('awaiting_second'));
  await server.release();
  expect(view.text()).not.toContain(TOP_UP_WAITS);
});

it('a top-up answered while on another task draws nothing there nor back', async () => {
  const server = api();
  const { view, go } = await onTheTask(server);
  await topUp(view);
  await go('/task/TSK-37');
  await server.answer(0, waits('awaiting_second'));
  expect(view.text()).not.toContain(TOP_UP_WAITS);
  await go('/task/TSK-36');
  await server.release();
  expect(view.text()).toContain('The stopped task');
  expect(view.text()).not.toContain(TOP_UP_WAITS);
});

it('a write answered while the page was rereading from Refresh is still said', async () => {
  const server = api();
  const { view } = await onTheTask(server);
  await topUp(view);
  await view.click('[data-refresh="task"]');
  await server.answer(0, waits('awaiting_second'));
  await server.release();
  await server.release();
  expect(view.text()).toContain('The stopped task');
  expect(paneText(view)).toContain(TOP_UP_WAITS);
});
