// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// #1277. Coverage and deadlines can change independently within one stream.

import { expect, it } from 'vitest';
import { at, connected, personTopic, tab, taskTopic } from './hosted-hub-recovery.ts';

it('settings alone leaves both pages on the floor until their own channels join', async () => {
  const { status, signal, task, board } = await tab();
  status('settings');
  await at(10_000);
  task.current = 2;
  board.current = 2;
  await at(40_000);
  expect(task.shown).toBe(2);
  expect(board.shown).toBe(2);
  task.current = 3;
  await at(55_000);
  status('board');
  await at(68_000);
  status(personTopic);
  await at(69_000);
  signal(personTopic, 'access');
  await at(70_000);
  expect(board.reads).toEqual([10_000, 40_000, 55_000, 68_000]);
  expect(task.reads).toEqual([10_000, 40_000, 70_000]);
  expect(task.shown).toBe(3);
});

it('only the board polls while a newly listed room waits to join', async () => {
  const { hosted, signal, board, task, held } = await connected();
  const room = 'conversation:55555555-5555-4555-8555-555555555555';
  await at(9000);
  hosted.boardAlso.push(hosted.channel(room));
  signal(personTopic, 'joined');
  await at(10_000);
  expect(held(room)).toBe(true);
  board.current = 2;
  await at(39_000);
  expect(board.shown).toBe(2);
  hosted.boardAlso.pop();
  signal(personTopic, 'access');
  await at(120_000);
  expect(held(room)).toBe(false);
  expect(board.reads).toEqual([0, 39_000]);
  expect(task.reads).toEqual([0]);
});

it('a withdrawn page drops a paced change while its neighbour still needs fallback', async () => {
  const { status, hosted, signal, board, task } = await tab();
  for (const topic of ['board', personTopic, taskTopic]) status(topic);
  await at(11_000);
  signal(taskTopic, 'changed');
  await at(12_000);
  task.current = null;
  hosted.refuse(taskTopic);
  signal(personTopic, 'access');
  await at(70_000);
  expect(task.shown).toBe('refused');
  expect(task.reads).toEqual([10_000, 12_000]);
  expect(board.reads).toEqual([10_000, 40_000, 70_000]);
});

it('a longer grant just before an early expiry keeps the earlier catch-up', async () => {
  const { hosted, signal, board, task } = await connected(60);
  await at(44_000);
  signal(personTopic, 'access');
  await at(44_999);
  expect(hosted.mints).toHaveLength(2);
  expect(task.reads).toEqual([0]);
  await at(45_000);
  expect(task.shown).toBe(2);
  await at(285_000);
  expect(task.reads).toEqual([0, 45_000, 285_000]);
  expect(board.reads).toEqual(task.reads);
  expect(hosted.mints).toHaveLength(4);
});

it('replacing a stream cancels its queued renewal even if a prompt answers late', async () => {
  const { hosted, signal, status, stopTask, board, task } = await connected();
  await at(239_000);
  hosted.slow = 3000;
  signal(personTopic, 'access');
  await at(241_000);
  hosted.slow = 0;
  stopTask();
  await at(241_001);
  for (const topic of ['board', personTopic, 'settings']) status(topic);
  await at(280_000);
  expect(hosted.mints).toEqual([['board', taskTopic], ['board'], ['board', taskTopic]]);
  expect(task.reads).toEqual([0]);
  expect(board.reads).toEqual([0, 241_001]);
});
