// SPDX-License-Identifier: AGPL-3.0-only
//
// A staff member's presence on the live board streams: online only in the business
// whose board tab is open, and the most recent input held across tabs.

import { expect, it, vi } from 'vitest';
import type { Listener } from '../../packages/core-records/src/index.ts';
import { followBoard } from '../../apps/api/live-board.ts';
import { startLiveTopics } from '../../apps/api/live.ts';
import {
  abortable,
  business,
  noop,
  other,
  person,
  reach,
  shown,
} from './live-board-stop-support.ts';

it('shows online only in the connected business until the last board tab closes', async () => {
  const topics = await startLiveTopics({
    listen: () => Promise.resolve(),
    close: () => Promise.resolve(),
  } as unknown as Listener);
  const first = abortable();
  const second = abortable();
  const on = { businessId: business, personId: person, recheckMs: 1000 };
  const ask = { joinedAs: () => Promise.resolve(person), reach, shown };
  const one = followBoard(first, topics, on, ask);
  const two = followBoard(second, topics, on, ask);
  try {
    expect(topics.connectedPeople?.(business).has(person)).toBe(true);
    expect(topics.connectedPeople?.(other).size).toBe(0);
    first.abort();
    await one;
    expect(topics.connectedPeople?.(business).has(person)).toBe(true);
    second.abort();
    await two;
    expect(topics.connectedPeople?.(business).size).toBe(0);
  } finally {
    await topics.close();
  }
});

it('keeps the most recent input across tabs until the last disconnect in that business', async () => {
  const topics = await startLiveTopics({
    listen: () => Promise.resolve(),
    close: () => Promise.resolve(),
  } as unknown as Listener);
  const join = (where: string) =>
    topics.subscribeBoard(where, person, noop, () => Promise.resolve());
  const status = (until?: number) =>
    topics
      .connectedPeople?.(
        business,
        until === undefined ? undefined : { personId: person, activeUntil: until },
      )
      ?.get(person);
  vi.useFakeTimers();
  try {
    const first = join(business);
    const elsewhere = join(other);
    const now = Date.now();
    expect(status(now + 300_000)).toBe('online');
    vi.advanceTimersByTime(200_000);
    const second = join(business);
    expect(status(Date.now() + 300_000)).toBe('online');
    first();
    vi.advanceTimersByTime(299_999);
    expect(status(now + 300_000)).toBe('online');
    expect(topics.connectedPeople?.(other).get(person)).toBe('away');
    vi.advanceTimersByTime(1);
    expect(status()).toBe('away');
    expect(status(Date.now() + 300_000)).toBe('online');
    second();
    expect(status()).toBeUndefined();
    const leave = join(business);
    expect(status()).toBe('away');
    leave();
    elsewhere();
  } finally {
    vi.useRealTimers();
    await topics.close();
  }
});
