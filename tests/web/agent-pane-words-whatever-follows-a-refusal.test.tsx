// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment jsdom
//
// #2636, the refused read as one rule: once the tab is answered a refusal or
// an outage for a read of this task, every Agent pane write begun before it is
// retired and its words are never drawn again, whatever follows the answer: a
// read that answers after it, or another reader of the same task in the tab
// that the page never hears from, also by its id in another case. Checked in
// every frame React commits. The other paths (a refused page drawn, a refusal
// batched with the write's answer, one never drawn, one the task timer joins
// to a newer answer) are in agent-pane-words-after-a-refused-read.test.tsx.

import { act } from 'react';
import { afterEach, expect, it } from 'vitest';
import { OperationsClient } from '../../apps/web/src/operations/client.ts';
import { json } from './mp-2-1-support.tsx';
import {
  api,
  onTheTask,
  PANE,
  paneText,
  TASK_ID,
  TOP_UP_WAITS,
  topUp,
  unmountAll,
  waits,
} from './agent-pane-words-support.tsx';

afterEach(unmountAll);

const saying = (frames: readonly string[], from: number): string[] =>
  frames.slice(from).filter((frame) => frame.includes(TOP_UP_WAITS));

it('a write answering after a refusal and a good read since draws nothing, in any frame', async () => {
  const server = api();
  const { view, frames } = await onTheTask(server);
  await topUp(view);
  await view.click('[data-refresh="task"]');
  await server.release(true);
  const refused = frames.length;
  await view.click('[data-refresh="task"]');
  await server.release();
  expect(view.host.querySelector(PANE)).not.toBeNull();
  await server.answer(0, waits('awaiting_second'));
  await server.release();
  expect(view.text()).toContain('The stopped task');
  expect(saying(frames, refused)).toEqual([]);
});

it('a task read lost on the way retires the words like a refusal, in any frame', async () => {
  const server = api();
  const { view, frames } = await onTheTask(server);
  await topUp(view);
  await server.answer(0, waits('awaiting_second'));
  await server.release();
  expect(paneText(view)).toContain(TOP_UP_WAITS);
  await view.click('[data-refresh="task"]');
  const before = frames.length;
  await server.release('down');
  expect(view.text()).toContain('could not be read');
  await view.click('[data-outcome="unavailable"] button');
  await server.release();
  expect(view.text()).toContain('The stopped task');
  expect(saying(frames, before)).toEqual([]);
});

/** Another reader in the tab (the dock panel, the assistant, a board) reads the task as `recordId` and is refused. */
async function refusedElsewhere(recordId: string): Promise<void> {
  const other = new OperationsClient({
    origin: '',
    businessKey: 'alpha',
    signedIn: true,
    sessionId: 'sid-36',
    fetch: async () =>
      await Promise.resolve(
        json({ refused: true, code: 'SCOPE_NOT_GRANTED', names: [], fixes: [] }, 403),
      ),
  });
  await act(async () => {
    expect('refused' in (await other.read('task.read', { recordId }))).toBe(true);
  });
}

/** The page with the top-up's waiting words said; the frames after it, and where they start. */
async function saidOnTheTask() {
  const server = api();
  const { view, frames } = await onTheTask(server);
  await topUp(view);
  await server.answer(0, waits('awaiting_second'));
  await server.release();
  expect(paneText(view)).toContain(TOP_UP_WAITS);
  return { view, frames, before: frames.length };
}

it('a refusal another reader of the task in the tab is answered retires the words, in any frame', async () => {
  const { view, frames, before } = await saidOnTheTask();
  await refusedElsewhere(TASK_ID);
  expect(paneText(view)).not.toContain(TOP_UP_WAITS);
  expect(saying(frames, before)).toEqual([]);
});

it('a refusal for the task id in another case retires the words, in any frame', async () => {
  const { view, frames, before } = await saidOnTheTask();
  // The server takes an id in any case for the same task.
  await refusedElsewhere(TASK_ID.toUpperCase());
  expect(paneText(view)).not.toContain(TOP_UP_WAITS);
  expect(saying(frames, before)).toEqual([]);
});
