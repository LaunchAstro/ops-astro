// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment jsdom
import { act, type ReactElement } from 'react';
import { expect, it, vi } from 'vitest';
import { useRead } from '../../apps/web/src/data/use-read.ts';
import { createLiveHub, FLOOR_MS } from '../../apps/web/src/data/live.ts';
import type { CallResult } from '../../apps/web/src/operations/client.ts';
import { mount } from './mount.tsx';

// Sol F1-FIX1 criterion 1, retitled by what it proves; its body is Sol's.
it('the unanswered live-read floor survives a stalled online retry', async () => {
  vi.useFakeTimers();
  let reads = 0;
  const hub = createLiveHub(() => Promise.resolve(null), { visible: () => true });
  function Probe(): ReactElement {
    const { state } = useRead<{ topic: string }>({
      grantKey: 'alpha:person',
      deps: [],
      run: () => {
        reads += 1;
        if (reads === 1) return Promise.resolve({ unavailable: true, because: 'Offline' });
        if (reads === 2) return new Promise(() => {});
        return Promise.resolve({ ok: true, value: { topic: 'task:one' } });
      },
      live: { hub, topic: (value) => value.topic },
    });
    return <p>{state.outcome}</p>;
  }
  const view = await mount(<Probe />);
  try {
    expect(view.text()).toBe('unavailable');
    await act(async () => {
      window.dispatchEvent(new Event('online'));
      await Promise.resolve();
    });
    expect(reads).toBe(2);
    expect(view.text()).toBe('loading');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(FLOOR_MS);
    });
    expect(
      view.text(),
      'C4 must reread on the 30-second floor even while the previous fetch stalls',
    ).toBe('ready');
  } finally {
    await view.unmount();
    vi.useRealTimers();
  }
});

type Topic = { topic: string };

/** Mount a live read whose nth read answers as `answer(n)` says; `reads` counts them. */
async function liveRead(answer: (n: number) => Promise<unknown>) {
  const counter = { reads: 0 };
  const hub = createLiveHub(() => Promise.resolve(null), { visible: () => true });
  function Probe(): ReactElement {
    const { state } = useRead<Topic>({
      grantKey: 'alpha:person',
      deps: [],
      run: () => {
        counter.reads += 1;
        return answer(counter.reads) as Promise<CallResult<Topic>>;
      },
      live: { hub, topic: (value) => value.topic },
    });
    return <p>{state.outcome}</p>;
  }
  return { counter, view: await mount(<Probe />) };
}

const after = <T,>(ms: number, value: T): Promise<T> =>
  new Promise((resolve) => {
    setTimeout(() => resolve(value), ms);
  });

// #1468: the floor armed only on `unavailable`, so a first read that never settled stayed loading.
it('a first live read that never settles is retried on the floor', async () => {
  vi.useFakeTimers();
  const { counter, view } = await liveRead((n) =>
    n === 1 ? new Promise(() => {}) : Promise.resolve({ ok: true, value: { topic: 'task:one' } }),
  );
  try {
    expect(view.text()).toBe('loading');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(FLOOR_MS);
    });
    expect(counter.reads, 'the floor asks again under a stalled first read').toBe(2);
    expect(view.text()).toBe('ready');
  } finally {
    await view.unmount();
    vi.useRealTimers();
  }
});

// #986: each floor tick retired the read in flight, so reads slower than the floor never landed.
it('a recovery read slower than the floor still lands', async () => {
  vi.useFakeTimers();
  const { view } = await liveRead((n) =>
    n === 1
      ? Promise.resolve({ unavailable: true, because: 'Offline' })
      : after(FLOOR_MS + 1_000, { ok: true, value: { topic: 'task:one' } }),
  );
  try {
    expect(view.text()).toBe('unavailable');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2 * FLOOR_MS + 1_000);
    });
    expect(view.text(), 'the read begun on the first tick answers at 61 s').toBe('ready');
  } finally {
    await view.unmount();
    vi.useRealTimers();
  }
});

// The overdue answer must not cross a refusal: a denial drawn since it began keeps it out.
it('a slow recovery read does not land over a refusal that came after it began', async () => {
  vi.useFakeTimers();
  const { view } = await liveRead((n) => {
    if (n === 1) return Promise.resolve({ unavailable: true, because: 'Offline' });
    if (n === 2) return after(FLOOR_MS + 1_000, { ok: true, value: { topic: 'task:one' } });
    return Promise.resolve({
      refused: true,
      code: 'FORBIDDEN',
      names: [],
      fixes: ['Ask for access again.'],
    });
  });
  try {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2 * FLOOR_MS + 1_000);
    });
    expect(view.text()).toBe('denied');
  } finally {
    await view.unmount();
    vi.useRealTimers();
  }
});
