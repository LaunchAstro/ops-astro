// SPDX-License-Identifier: AGPL-3.0-only
import { afterEach, expect, it, vi } from 'vitest';
import {
  commandMediaStore,
  MediaStoreExpired,
} from '../../packages/core-records/src/review/media-budget.ts';
import { DATABASE_STORAGE } from '../../packages/core-records/src/review/storage.ts';
afterEach(() => vi.useRealTimers());

it('slow successful ranges consume one budget rather than renewing it', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(1000);
  const deadlines: number[] = [];
  const store = commandMediaStore(
    {
      ...DATABASE_STORAGE,
      readRange: async (_key, _from, length, deadlineAt) => {
        deadlines.push(deadlineAt!);
        await new Promise((resolve) => {
          setTimeout(resolve, 20);
        });
        return new Uint8Array(length);
      },
    },
    100,
  );
  const reading = (async () => {
    const next = async (i: number): Promise<void> => {
      if (i === 100) return;
      await store.readRange('key', i, 1);
      await next(i + 1);
    };
    await next(0);
  })();
  const failed = expect(reading).rejects.toBeInstanceOf(MediaStoreExpired);
  await vi.advanceTimersByTimeAsync(100);
  await failed;
  expect(deadlines).toEqual([1100, 1100, 1100, 1100, 1100]);
  await expect(store.remove('key')).rejects.toBeInstanceOf(MediaStoreExpired);
});

it('a store that stops answering releases its caller by the shared deadline and grace', async () => {
  vi.useFakeTimers();
  const store = commandMediaStore(
    { ...DATABASE_STORAGE, open: async () => await new Promise(() => {}) },
    50,
  );
  const failed = expect(store.open('key')).rejects.toBeInstanceOf(MediaStoreExpired);
  await vi.advanceTimersByTimeAsync(1050);
  await failed;
});
