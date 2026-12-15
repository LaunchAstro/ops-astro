// SPDX-License-Identifier: AGPL-3.0-only
//
// INB-1f: closing the live topics stops every live stream, a board's, a
// task's or a tab's C4 stream of several topics, and resolves only once no
// question one asked is still in flight. The pool closes after it, so a recheck that was running can never send its
// next statement down a connection that has already ended.

import type { SSEStreamingApi } from 'hono/streaming';
import { setTimeout } from 'node:timers/promises';
import { describe, expect, it, vi } from 'vitest';
import type { CommandRefusal } from '../../packages/core-commands/src/index.ts';
import type { Listener } from '../../packages/core-records/src/index.ts';
import { followBoard } from '../../apps/api/live-board.ts';
import { follow, type Watching } from '../../apps/api/live-follow.ts';
import { startLiveTopics, type LiveTopics } from '../../apps/api/live.ts';

const noop = (): void => {};

/** A stream that records nothing and can be aborted, as the tab leaving does. */
function abortable(): SSEStreamingApi {
  let aborted = false;
  const onAbort: (() => void)[] = [];
  return {
    get aborted() {
      return aborted;
    },
    onAbort(callback: () => void) {
      onAbort.push(callback);
    },
    writeSSE: () => Promise.resolve(),
    abort() {
      aborted = true;
      for (const callback of onAbort) callback();
    },
  } as unknown as SSEStreamingApi;
}

const business = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const person = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const task = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const other = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';

const reach = (): Promise<string> => Promise.resolve('tasks');
const shown = (): Promise<string> => Promise.resolve('inbox');

/** Each stream, started with `ask` as the question its recheck asks. */
const streams: [
  string,
  (t: LiveTopics, s: SSEStreamingApi, ask: () => Promise<void>) => Promise<void>,
][] = [
  [
    'board',
    async (topics, stream, ask) => {
      const joinedAs = async (): Promise<string> => {
        await ask();
        return person;
      };
      const on = { businessId: business, personId: person, recheckMs: 5 };
      await followBoard(stream, topics, on, { joinedAs, reach, shown });
    },
  ],
  [
    'task',
    async (topics, stream, ask) => {
      const may = async (): Promise<string> => {
        await ask();
        return task;
      };
      const watches = [{ label: task, taskId: task }];
      await follow(stream, { topics, recheckMs: 5 }, watches, answering(may));
    },
  ],
  [
    'C4 topics',
    async (topics, stream, ask) => {
      const may = async (): Promise<string> => {
        await ask();
        return task;
      };
      const watches = [task, other].map((id) => ({ label: `task:${id}`, taskId: id }));
      await follow(stream, { topics, recheckMs: 5 }, watches, answering(may));
    },
  ],
];

/** A stream's questions, every one answered by `may`. */
function answering(may: () => Promise<string>): Watching {
  return {
    businessId: business,
    atDoor: async (taskIds) => await Promise.all(taskIds.map(async () => await may())),
    again: may,
  };
}

// eslint-disable-next-line max-lines-per-function -- both stop orders for both stream kinds
describe('INB-1 live stream stop', () => {
  it.each(streams)(
    'closing the topics stops a %s stream, waits for its question in flight, and asks nothing after',
    async (_name, start) => {
      const listener = {
        listen: (_channel: string, _payload: unknown, onListening: () => void) => {
          onListening();
          return Promise.resolve();
        },
        close: () => Promise.resolve(),
      } as unknown as Listener;
      const topics = await startLiveTopics(listener);
      const stream = abortable();
      let asked = 0;
      let finish = noop;
      const held = new Promise<void>((resolve) => {
        finish = resolve;
      });
      // The recheck's question is held open: a query in flight when close is called.
      const running = start(topics, stream, async () => {
        asked += 1;
        await held;
      });
      await vi.waitFor(() => expect(asked).toBe(1));

      const closing = topics.close();
      const first = await Promise.race([closing.then(() => 'closed'), setTimeout(50, 'waiting')]);
      expect(stream.aborted, 'close ends the stream').toBe(true);
      expect(first, 'close waits for the question in flight').toBe('waiting');

      finish();
      await closing;
      await running;
      const atClose = asked;
      await setTimeout(50);
      expect(asked, 'nothing is asked once close has resolved').toBe(atClose);
    },
  );

  it.each(streams)(
    'a late %s stream is stopped before topic closure ends',
    async (_name, start) => {
      const listener = {
        listen: (_channel: string, _payload: unknown, onListening: () => void) => {
          onListening();
          return Promise.resolve();
        },
        close: () => Promise.resolve(),
      } as unknown as Listener;
      const topics = await startLiveTopics(listener);
      const first = abortable();
      let asked = 0;
      let finish = noop;
      const held = new Promise<void>((resolve) => {
        finish = resolve;
      });
      const firstRunning = start(topics, first, async () => {
        asked += 1;
        await held;
      });
      await vi.waitFor(() => expect(asked).toBe(1));

      const closing = topics.close();
      await vi.waitFor(() => expect(first.aborted).toBe(true));
      // The HTTP listener can still admit this stream while close waits for the first.
      const late = abortable();
      const lateRunning = start(topics, late, () => Promise.resolve());
      finish();
      await closing;
      await firstRunning;
      const stoppedAtClose = late.aborted;
      late.abort();
      await lateRunning;
      expect(stoppedAtClose).toBe(true);
    },
  );

  it('a C4 stream that has closed one topic is still stopped by close, which waits for its question', async () => {
    const topics = await startLiveTopics({
      listen: (_channel: string, _payload: unknown, onListening: () => void) => {
        onListening();
        return Promise.resolve();
      },
      close: () => Promise.resolve(),
    } as unknown as Listener);
    const stream = abortable();
    let finish = noop;
    const held = new Promise<void>((resolve) => {
      finish = resolve;
    });
    let heldAsks = 0;
    const refused = { code: 'NOT_FOUND' } as unknown as CommandRefusal;
    // The other topic is refused on its first recheck, so it closes alone; the task's question is held open.
    const asks: Watching = {
      businessId: business,
      atDoor: async (taskIds) => await Promise.resolve(taskIds),
      async again(taskId) {
        if (taskId === other) return refused;
        heldAsks += 1;
        await held;
        return task;
      },
    };
    const watches = [other, task].map((id) => ({ label: `task:${id}`, taskId: id }));
    const running = follow(stream, { topics, recheckMs: 5 }, watches, asks);
    await vi.waitFor(() => expect(heldAsks).toBe(1));

    const closing = topics.close();
    const first = await Promise.race([closing.then(() => 'closed'), setTimeout(50, 'waiting')]);
    expect(stream.aborted, 'close ends the stream').toBe(true);
    expect(first, 'close waits for the question in flight').toBe('waiting');
    finish();
    await closing;
    await running;
  });

  it('a stream admitted once closing is stopped at once, asks nothing, and close waits for it', async () => {
    const topics = await startLiveTopics({
      listen: (_channel: string, _payload: unknown, onListening: () => void) => {
        onListening();
        return Promise.resolve();
      },
      close: () => Promise.resolve(),
    } as unknown as Listener);
    let release = noop;
    const letGo = new Promise<void>((resolve) => {
      release = resolve;
    });
    let unsubscribe = noop;
    const closing = topics.close();
    // A subscriber still letting go when it is stopped: close resolves only after.
    unsubscribe = topics.subscribe(business, task, noop, async () => {
      await letGo;
      unsubscribe();
    });
    const first = await Promise.race([closing.then(() => 'closed'), setTimeout(20, 'waiting')]);
    release();
    await closing;
    expect(first, 'close waits for a late stop').toBe('waiting');

    let asked = 0;
    const count =
      <T>(answer: T) =>
      async (): Promise<T> => {
        asked += 1;
        return await Promise.resolve(answer);
      };
    const late = abortable();
    const on = { businessId: business, personId: person, recheckMs: 5 };
    await followBoard(late, topics, on, {
      joinedAs: count(person),
      reach: count('tasks'),
      shown: count('inbox'),
    });
    await setTimeout(20);
    expect(late.aborted, 'stopped at once').toBe(true);
    expect(asked, 'asks nothing').toBe(0);
  });
});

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
