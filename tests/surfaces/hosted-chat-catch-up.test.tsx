// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// #1277. Times are absolute milliseconds. The list opens before the first
// subscription, so a complete join at time zero gives two distinct reads.

import { expect, it, vi } from 'vitest';
import { at, chatTab, common, first, personal, second } from './hosted-chat-tab.tsx';

async function connected(...rooms: string[]) {
  const tab = await chatTab(...rooms);
  await at(0, () => tab.join(...common, ...rooms));
  expect(tab.reads).toEqual([0, 0]);
  return tab;
}

it('a late room join refreshes unread while an older fallback read is still pending', async () => {
  const { join, reads, state, shown, resume } = await chatTab(first);
  await at(0, () => join(...common));
  await at(10_000);
  expect(reads).toEqual([0, 10_000]);
  state.unread = 2;
  state.pauseNext = true;
  await at(40_000);
  expect(reads).toEqual([0, 10_000, 40_000]);
  expect(shown()).toBe('1');
  state.unread = 3;
  await at(41_000, () => join(first));
  expect(shown()).toBe('3');
  await at(45_000, resume);
  await at(140_000);
  expect(shown()).toBe('3');
  expect(reads).toEqual([0, 10_000, 40_000, 41_000]);
});

it('a commit during the scheduled read after an early renewal wins once across both channels', async () => {
  const { hosted, reads, state, signal, shown, resume } = await connected(first);
  await at(239_000, () => signal(personal, 'joined'));
  expect(hosted.mints).toHaveLength(2);
  state.unread = 2;
  state.pauseNext = true;
  await at(240_000);
  expect(hosted.mints).toHaveLength(3);
  expect(reads).toEqual([0, 0, 240_000]);
  state.unread = 3;
  await at(240_100, () => {
    signal(first);
    signal('board');
  });
  await at(243_100);
  expect(shown()).toBe('3');
  await at(250_000, resume);
  await at(350_000);
  expect(shown()).toBe('3');
  expect(reads).toEqual([0, 0, 240_000, 243_000]);
});

it('two losses while hidden and a fresh connection need only one read on return', async () => {
  const { channel, hosted, join, reads, shown, signal, state } = await connected(first);
  const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
  await at(5000, () => {
    document.dispatchEvent(new Event('visibilitychange'));
    channel(first).status('CHANNEL_ERROR');
  });
  state.unread = 2;
  await at(8000, () => join(first));
  await at(14_000, () => channel(first).status('CHANNEL_ERROR'));
  await at(54_001);
  expect(hosted.mints).toHaveLength(2);
  await at(55_000, () => join(...common, first));
  await at(60_000, () => signal(first));
  await at(92_000);
  expect(reads).toEqual([0, 0]);
  expect(shown()).toBe('1');
  visibility.mockReturnValue('visible');
  await at(92_000, () => document.dispatchEvent(new Event('visibilitychange')));
  expect(shown()).toBe('2');
  state.unread = 3;
  await at(100_000, () => signal(first));
  await at(190_000);
  expect(shown()).toBe('3');
  expect(reads).toEqual([0, 0, 92_000, 100_000]);
});

it('switching rooms after reconnect ignores the retired stream even on a shared channel', async () => {
  const tab = await connected(first, second);
  await at(5000);
  const leave = tab.follow(second);
  await at(5001, () => tab.join(...common, first, second));
  const retired = tab.channel(first);
  await at(10_000, () => tab.channel(second).status('CHANNEL_ERROR'));
  await at(12_000, () => tab.join(second));
  await at(14_000, () => {
    leave();
    tab.follow(first);
  });
  await at(15_000, () => tab.join(...common, first, second));
  expect(tab.hosted.mints).toEqual([['board'], ['board', second], ['board', first]]);
  await at(19_000, () => {
    retired.send({ event: 'changed', payload: { r: 'late' } });
    retired.status('CLOSED');
  });
  tab.state.unread = 2;
  await at(31_000, () => tab.signal(first));
  expect(tab.shown()).toBe('2');
  await at(130_000);
  expect(tab.reads).toEqual([0, 0, 5001, 12_000, 15_000, 31_000]);
  expect(tab.history).toEqual([
    [second, 5001],
    [second, 12_000],
    [first, 15_000],
    [first, 31_000],
  ]);
});

it('closing Chat cancels a paced change and a queued catch-up behind a slow renewal', async () => {
  const { hosted, signal, reads, shown, state, channel, close } = await connected(first);
  const oldRoom = channel(first);
  hosted.slow = 5000;
  await at(238_000, () => signal(personal, 'joined'));
  state.unread = 2;
  await at(239_000, () => signal(first));
  expect(shown()).toBe('2');
  await at(239_500, () => signal(first));
  await at(241_000);
  expect(hosted.mints).toHaveLength(1);
  await close();
  await at(245_000, () => {
    oldRoom.status('SUBSCRIBED');
    oldRoom.send({ event: 'changed', payload: { r: 'late' } });
    window.dispatchEvent(new Event('online'));
  });
  await at(500_000);
  expect(hosted.mints).toHaveLength(2);
  expect(reads).toEqual([0, 0, 239_000]);
});

it('a late join from a removed room cannot silence fallback for its replacement', async () => {
  const tab = await chatTab(first, second);
  await at(0, () => tab.join(...common, first));
  const oldRoom = tab.channel(second);
  await at(10_000);
  await at(15_000, () => tab.replaceRooms(first));
  await at(20_000, () => tab.replaceRooms(first, second));
  const replacement = tab.channel(second);
  expect(replacement).not.toBe(oldRoom);
  await at(21_000, () => oldRoom.status('SUBSCRIBED'));
  await at(22_000);
  tab.state.otherUnread = 1;
  await at(51_000);
  const whileWaiting = tab.shown();
  tab.state.otherUnread = 2;
  await at(55_000, () => replacement.status('SUBSCRIBED'));
  await at(150_000);
  const outcome = { whileWaiting, recovered: tab.shown(), reads: tab.reads };
  expect(outcome, JSON.stringify(outcome)).toEqual({
    whileWaiting: '2',
    recovered: '3',
    reads: [0, 10_000, 50_000, 55_000],
  });
});

it('only the returning room can prompt a renewal or deliver its next revision', async () => {
  const tab = await connected(first, second);
  const retired = tab.channel(second);
  await at(5000, () => tab.replaceRooms(first));
  await at(10_000, () => tab.replaceRooms(first, second));
  const current = tab.channel(second);
  const change = { event: 'changed', payload: { r: 'after-return' } };
  await at(11_000, () => {
    retired.send(change);
    retired.send({ event: 'access', payload: { r: 'old-access' } });
    retired.send({ event: 'joined', payload: { r: 'old-join' } });
  });
  expect(tab.reads).toEqual([0, 0]);
  expect(tab.hosted.mints).toHaveLength(3);
  await at(15_000, () => current.status('SUBSCRIBED'));
  tab.state.otherUnread = 1;
  await at(19_000, () => {
    retired.status('CLOSED');
    retired.send({ event: 'inbox', payload: { r: 'old-inbox' } });
  });
  await at(23_000, () => current.send(change));
  expect(tab.shown()).toBe('2');
  await at(32_000, () => tab.signal(second, 'access'));
  tab.state.otherUnread = 2;
  await at(37_000, () => tab.signal(second));
  await at(110_000);
  expect(tab.shown()).toBe('3');
  expect(tab.hosted.mints).toHaveLength(4);
  expect(tab.reads).toEqual([0, 0, 15_000, 23_000, 37_000]);
});

it('a closed room stays retired while a fresh grant restores its coverage', async () => {
  const tab = await connected(first);
  const closed = tab.channel(first);
  await at(5000, () => closed.status('CLOSED'));
  await at(6000, () => {
    closed.status('SUBSCRIBED');
    closed.send({ event: 'joined', payload: { r: 'late' } });
  });
  expect(tab.hosted.mints).toHaveLength(1);
  expect(tab.reads).toEqual([0, 0]);
  await at(7000, () => tab.signal(personal, 'access'));
  tab.state.unread = 2;
  await at(9000, () => tab.join(first));
  expect(tab.shown()).toBe('2');
  await at(13_000, () => closed.status('CHANNEL_ERROR'));
  tab.state.unread = 3;
  await at(26_000, () => tab.signal(first));
  await at(100_000);
  expect(tab.shown()).toBe('3');
  expect(tab.hosted.mints).toHaveLength(2);
  expect(tab.reads).toEqual([0, 0, 9000, 26_000]);
});
