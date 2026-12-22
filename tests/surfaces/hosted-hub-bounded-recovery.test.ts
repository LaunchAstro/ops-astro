// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// #1277. All times are milliseconds since the initial hosted mint.

import { expect, it, vi } from 'vitest';
import { at, connected, optOut, personTopic, tab, taskTopic } from './hosted-hub-recovery.ts';

async function waitingForTask() {
  const page = await tab();
  for (const topic of ['board', personTopic, 'settings']) page.status(topic);
  await at(10_000);
  expect(page.task.reads).toEqual([10_000]);
  expect(page.task.shown).toBe(1);
  page.task.current = 2;
  return page;
}

it('one board join keeps live updates and a silent task catches up by 40 s', async () => {
  const { status, signal, task, board, hub } = await tab();
  status('board');
  await at(9999);
  expect(task.reads).toEqual([]);
  await at(10_000);
  expect(task.shown).toBe(1);
  task.current = 2;
  board.current = 2;
  await at(15_000);
  signal('board', 'changed');
  await at(15_001);
  expect(board.reads).toEqual([10_000, 15_000]);
  expect(board.shown).toBe(2);
  await at(40_000);
  expect(hub.downSince).toBeNull();
  expect([task.shown, task.reads.length]).toEqual([2, 2]);
});

it('shared settings alone cannot leave the task stale for successive 30 s floors', async () => {
  const { task, hub } = await waitingForTask();
  const explicit = optOut(hub);
  await at(40_000);
  const first = task.shown;
  task.current = 3;
  await at(70_000);
  const second = task.shown;
  expect(explicit).not.toHaveBeenCalled();
  task.current = 4;
  await at(100_000);
  expect(explicit).not.toHaveBeenCalled();
  expect({ revisions: [first, second, task.shown], reads: task.reads.length }).toEqual({
    revisions: [2, 3, 4],
    reads: 4,
  });
});

it('a late task join refreshes once and leaves no extra polling after all join', async () => {
  const { task, board, status, signal, hub } = await waitingForTask();
  const explicit = optOut(hub);
  await at(85_000);
  expect(explicit).not.toHaveBeenCalled();
  const before = task.reads.length;
  const boardBefore = board.reads.length;
  task.current = 3;
  status(taskTopic);
  await at(90_000);
  expect(task.shown).toBe(3);
  expect(explicit).toHaveBeenCalledOnce();
  task.current = 4;
  await at(95_000);
  signal(taskTopic, 'changed');
  await at(239_999);
  expect(task.shown).toBe(4);
  expect(task.reads.slice(before)).toEqual([85_000, 95_000]);
  expect(board.reads).toHaveLength(boardBefore);
  expect(explicit).toHaveBeenCalledTimes(2);
});

it('a silent task still hears the scheduled renewal at 240 s', async () => {
  const { task } = await waitingForTask();
  await at(239_999);
  task.current = 3;
  await at(240_000);
  expect(task.shown).toBe(3);
  expect(task.reads.at(-1)).toBe(240_000);
});

it('partial coverage skips hidden reads and refreshes on return except for opt-outs', async () => {
  const { task, board, hub, signal } = await waitingForTask();
  const explicit = optOut(hub);
  const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
  document.dispatchEvent(new Event('visibilitychange'));
  await at(15_000);
  signal('board', 'changed');
  await at(82_000);
  expect(task.reads).toEqual([10_000]);
  expect(board.reads).toEqual(task.reads);
  visibility.mockReturnValue('visible');
  document.dispatchEvent(new Event('visibilitychange'));
  await at(82_001);
  expect(task.shown).toBe(2);
  expect(task.reads).toEqual([10_000, 82_000]);
  expect(explicit).not.toHaveBeenCalled();
});

it('removing a silent task ends its reads while the board keeps working', async () => {
  const { stopTask, board, task, status, hosted, held, signal } = await waitingForTask();
  await at(15_000);
  stopTask();
  await at(15_001);
  expect(hosted.mints.at(-1)).toEqual(['board']);
  expect(held(taskTopic)).toBe(false);
  for (const topic of ['board', personTopic, 'settings']) status(topic);
  await at(20_000);
  board.current = 2;
  signal('board', 'changed');
  await at(256_000);
  expect(board.shown).toBe(2);
  expect(task.reads).toEqual([10_000]);
});

it('a hidden grant withdrawal closes the silent task and checks the refusal once', async () => {
  const { task, hosted, hub, signal, held } = await waitingForTask();
  const explicit = optOut(hub);
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
  document.dispatchEvent(new Event('visibilitychange'));
  await at(15_000);
  hosted.refuse(taskTopic);
  task.current = null;
  signal(personTopic, 'access');
  await at(15_001);
  expect(held(taskTopic)).toBe(false);
  expect(explicit).toHaveBeenCalledWith('closed');
  expect(task.shown).toBe('refused');
  await at(256_000);
  expect(explicit).toHaveBeenCalledOnce();
  expect(task.reads).toEqual([10_000, 15_000]);
});

it('no joins keep the visible floor, return and online reads with opt-outs', async () => {
  const { task, board, hub } = await tab();
  const explicit = optOut(hub);
  await at(29_999);
  expect(task.reads).toEqual([]);
  await at(30_000);
  expect(task.shown).toBe(1);
  const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
  task.current = 2;
  await at(61_000);
  expect(task.reads).toEqual([30_000]);
  visibility.mockReturnValue('visible');
  document.dispatchEvent(new Event('visibilitychange'));
  await at(62_000);
  expect(task.shown).toBe(2);
  window.dispatchEvent(new Event('online'));
  await at(63_000);
  expect(task.reads).toEqual([30_000, 61_000, 62_000]);
  expect(board.reads).toEqual(task.reads);
  expect(explicit).not.toHaveBeenCalled();
  expect(hub.downSince).toBeNull();
});

it('loss after joining allows ten seconds then a thirty second fallback', async () => {
  const { status, task, board, hub, held } = await connected();
  await at(5000);
  status(taskTopic, 'CHANNEL_ERROR');
  await at(14_999);
  expect(held(taskTopic)).toBe(true);
  await at(15_000);
  expect(held(taskTopic)).toBe(false);
  await at(44_999);
  expect(task.shown).toBe(1);
  await at(45_000);
  expect(task).toEqual({ current: 2, shown: 2, reads: [0, 45_000] });
  expect(board.reads).toEqual(task.reads);
  expect(hub.downSince).toBeNull();
});

it('a quiet connection catches a missed change once at 240 s', async () => {
  const { task, board, hosted } = await connected();
  await at(239_999);
  expect(task.shown).toBe(1);
  await at(240_000);
  expect(task).toEqual({ current: 2, shown: 2, reads: [0, 240_000] });
  expect(board.reads).toEqual(task.reads);
  expect(hosted.mints).toHaveLength(2);
});

it('a grant ending at 60 s still renews and refreshes at 45 s', async () => {
  const { task, board, hosted } = await connected(60);
  await at(44_999);
  expect(task.shown).toBe(1);
  await at(45_000);
  expect(hosted.mints).toHaveLength(2);
  expect(task).toEqual({ current: 2, shown: 2, reads: [0, 45_000] });
  expect(board.reads).toEqual(task.reads);
});

it('hidden pages skip scheduled reads and catch up once when shown', async () => {
  const { task, board, hosted } = await connected();
  const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
  document.dispatchEvent(new Event('visibilitychange'));
  await at(241_000);
  expect(hosted.mints).toHaveLength(2);
  expect(task.reads).toEqual([0]);
  expect(board.reads).toEqual([0]);
  visibility.mockReturnValue('visible');
  document.dispatchEvent(new Event('visibilitychange'));
  await at(245_000);
  expect(task).toEqual({ current: 2, shown: 2, reads: [0, 241_000] });
  expect(board.reads).toEqual(task.reads);
});

it('three early access answers preserve every 240 s catch-up for both pages', async () => {
  const { task, board, hosted, signal, hub } = await connected();
  const prompt = async (ms: number) => {
    await at(ms);
    const before = hosted.mints.length;
    signal(personTopic, 'access');
    await at(ms + 1);
    expect(hosted.mints).toHaveLength(before + 1);
  };
  board.current = 2;
  await prompt(239_000);
  await at(239_999);
  expect(task.reads).toEqual([0]);
  expect(board.reads).toEqual([0]);
  await at(240_000);
  const first = [task.shown, board.shown];
  task.current = 3;
  board.current = 3;
  await prompt(478_000);
  await at(480_000);
  const second = [task.shown, board.shown];
  task.current = 4;
  board.current = 4;
  await prompt(717_000);
  await at(720_000);
  expect(hub.downSince).toBeNull();
  expect({
    revisions: [first, second, [task.shown, board.shown]],
    reads: [task.reads.length, board.reads.length],
  }).toEqual({
    revisions: [
      [2, 2],
      [3, 3],
      [4, 4],
    ],
    reads: [4, 4],
  });
});

it('new board coverage at 239.5 s keeps the unaffected task due at 240 s', async () => {
  const { task, board, hosted, signal, status } = await connected();
  const room = 'conversation:55555555-5555-4555-8555-555555555555';
  await at(239_000);
  board.current = 2;
  hosted.boardAlso.push(hosted.channel(room));
  signal(personTopic, 'joined');
  await at(239_500);
  status(room);
  await at(239_999);
  expect(board.reads).toEqual([0, 239_500]);
  expect(board.shown).toBe(2);
  expect(task.reads).toEqual([0]);
  await at(240_000);
  expect(task).toEqual({ current: 2, shown: 2, reads: [0, 240_000] });
});

it('a prompt pending at 240 s preserves one catch-up after settlement', async () => {
  const { task, board, hosted, signal } = await connected();
  await at(239_000);
  hosted.slow = 3000;
  signal(personTopic, 'access');
  await at(241_999);
  expect(hosted.mints).toHaveLength(1);
  expect(task.reads).toEqual([0]);
  expect(board.reads).toEqual([0]);
  await at(245_000);
  expect(hosted.mints.length).toBeGreaterThanOrEqual(2);
  expect(task.shown).toBe(2);
  expect(task.reads).toHaveLength(2);
  expect(board.reads).toEqual(task.reads);
  await at(275_000);
  expect(task.reads).toHaveLength(2);
  expect(board.reads).toEqual(task.reads);
});
