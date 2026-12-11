// SPDX-License-Identifier: AGPL-3.0-only

import { afterEach, expect, it, vi } from 'vitest';
import { VoiceSaveQueue } from '../../apps/web/src/screens/brand-voice/save-queue.ts';
import { endThenSignOut, PENDING_WRITE_WAIT_MS } from '../../apps/web/src/sign-out.ts';

const queued = (main: string, edit: number) => ({ answer: { main, followup: '', note: '' }, edit });
const deferred = () => {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
};
afterEach(() => vi.useRealTimers());

it('the deadline discards detached values waiting behind an unanswered earlier save', async () => {
  vi.useFakeTimers();
  const old = deferred();
  const sent: string[] = [];
  let current = true;
  const queue = new VoiceSaveQueue(
    async (_code, value) => {
      sent.push(value.answer.main as string);
      if (value.edit === 1) await old.promise;
    },
    () => current,
  );
  queue.schedule('name', queued('Older', 1));
  await vi.advanceTimersByTimeAsync(650);
  queue.schedule('name', queued('Middle', 2));
  await vi.advanceTimersByTimeAsync(650);
  queue.schedule('name', queued('Newest', 3));
  const drain = queue.capture();
  expect(drain).toBeDefined();
  current = false;
  const controller = new AbortController();
  const running = drain!(controller.signal);
  controller.abort();
  old.resolve();
  await running;
  await vi.advanceTimersByTimeAsync(650);
  expect(sent).toEqual(['Older']);
});

it('a detached queue survives unmount and preserves every already-debounced edit in order', async () => {
  vi.useFakeTimers();
  const old = deferred();
  const sent: string[] = [];
  const queue = new VoiceSaveQueue(
    async (_code, value) => {
      sent.push(value.answer.main as string);
      if (value.edit === 1) await old.promise;
    },
    () => true,
  );
  queue.schedule('name', queued('A', 1));
  await vi.advanceTimersByTimeAsync(650);
  queue.schedule('name', queued('B', 2));
  await vi.advanceTimersByTimeAsync(650);
  queue.schedule('name', queued('A', 3));
  const drain = queue.capture();
  queue.active = false;
  queue.stop();
  const running = drain!(new AbortController().signal);
  old.resolve();
  await running;
  expect(sent).toEqual(['A', 'B', 'A']);
});

it('a rejected drain cannot suppress another write or session.end', async () => {
  const sent: string[] = [];
  await endThenSignOut(
    () => {
      sent.push('session.end');
      return Promise.resolve();
    },
    {
      apiOrigin: '',
      fetch: () => {
        sent.push('sign-out route');
        return Promise.resolve(new Response('{}'));
      },
    },
    { businessKey: 'alpha', sessionId: 'old-session' },
    [
      () => Promise.reject(new Error('Failed')),
      () => {
        sent.push('saved');
        return Promise.resolve();
      },
    ],
  );
  expect(sent).toEqual(['saved', 'session.end', 'sign-out route', 'sign-out route']);
});

it('the real sign-out deadline aborts detached work before session.end starts', async () => {
  vi.useFakeTimers();
  let signal: AbortSignal | undefined;
  const record = vi.fn(() => {
    expect(signal?.aborted).toBe(true);
    return Promise.resolve();
  });
  const running = endThenSignOut(
    record,
    { apiOrigin: '', fetch: () => Promise.resolve(new Response('{}')) },
    { businessKey: 'alpha', sessionId: 'old-session' },
    [
      (held) => {
        signal = held;
        return new Promise(() => {});
      },
    ],
  );
  await vi.advanceTimersByTimeAsync(PENDING_WRITE_WAIT_MS - 1);
  expect(record).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  await running;
  expect(record).toHaveBeenCalledOnce();
});
