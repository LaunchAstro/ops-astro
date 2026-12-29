// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only

import { act } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { readOpeningPreferences } from '../../apps/web/src/data/opening-reads.ts';
import { OperationsClient } from '../../apps/web/src/operations/client.ts';
import { SessionStore } from '../../apps/web/src/session/token.ts';
import { refused } from '../surfaces/task-page-fixture.tsx';
import { timerApp, timerWorld } from './task-bound-timer-support.tsx';
import { tick } from './task-page-stub.tsx';

afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

const retryButton = 'main [data-outcome="unavailable"] button';

it('a busy task waits for Try again and recovers without sending a write', async () => {
  const world = timerWorld();
  let reads = 0;
  const writes: string[] = [];
  const fetch: typeof globalThis.fetch = (url, init) => {
    const body: unknown = JSON.parse(String(init?.body ?? '{}'));
    if (typeof body === 'object' && body !== null && 'operationId' in body)
      writes.push(String(url));
    if (String(url).endsWith('/task/read') && ++reads <= 2)
      return Promise.resolve(refused('QUOTA_EXCEEDED', 429));
    return world.fetch(url, init);
  };
  const { view } = await timerApp({ ...world, fetch });
  const page = () => view.find('main')?.textContent;
  expect(view.find('main [data-refusal="QUOTA_EXCEEDED"]')?.textContent).toContain('busy');
  expect(page()).not.toContain('administrator');
  expect(page()).not.toContain('Alpha work');
  expect(view.host.querySelector(retryButton)?.textContent).toBe('Try again');
  expect(reads).toBe(1);
  expect(
    world.sent.filter((sent) =>
      ['/task/mentionable', '/task/execution', '/person/list'].includes(sent.path),
    ),
  ).toEqual([]);
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  await view.click(retryButton);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(60_000);
  });
  vi.useRealTimers();
  expect(page()).toContain('busy');
  expect(reads).toBe(2);
  await view.click(retryButton);
  await tick();
  expect(page()).toContain('Alpha work');
  expect(view.host.querySelector(retryButton)).toBeNull();
  expect(reads).toBe(3);
  expect(writes).toEqual([]);
});

it('a forbidden task still explains the access refusal and offers no retry', async () => {
  const world = timerWorld();
  let reads = 0;
  const fetch: typeof globalThis.fetch = (url, init) => {
    if (!String(url).endsWith('/task/read')) return world.fetch(url, init);
    reads += 1;
    return Promise.resolve(refused('SCOPE_NOT_GRANTED', 403));
  };
  const { view } = await timerApp({ ...world, fetch });
  expect(view.find('main [data-refusal="SCOPE_NOT_GRANTED"]')?.textContent).toContain(
    "You don't have access to see the task. Ask an administrator",
  );
  expect(view.host.querySelector(retryButton)).toBeNull();
  expect(view.find('main [data-task]')).toBeNull();
  expect(reads).toBe(1);
});

it('a lost connection stays distinct from a busy or forbidden task', async () => {
  const world = timerWorld();
  const fetch: typeof globalThis.fetch = (url, init) =>
    String(url).endsWith('/task/read')
      ? Promise.reject(new TypeError('Offline'))
      : world.fetch(url, init);
  const { view } = await timerApp({ ...world, fetch });
  const message = view.find('main [data-outcome="unavailable"]')?.textContent;
  expect(message).toContain('Offline');
  expect(message).not.toMatch(/busy|administrator/u);
  expect(view.host.querySelector(retryButton)?.textContent).toBe('Try again');
});

it('retrying a busy timer readback does not replay Start', async () => {
  const world = timerWorld();
  let busy = false;
  const fetch: typeof globalThis.fetch = (url, init) =>
    busy && String(url).endsWith('/task/read')
      ? Promise.resolve(refused('QUOTA_EXCEEDED', 429))
      : world.fetch(url, init);
  const { view } = await timerApp({ ...world, fetch });
  busy = true;
  await view.click('main [data-time-log-section] [data-timer]');
  await tick();
  expect(view.find('main [data-task]')).toBeNull();
  expect(view.find('main [data-refusal="QUOTA_EXCEEDED"]')).not.toBeNull();
  busy = false;
  await view.click(retryButton);
  await tick();
  expect(view.find('main [data-task]')?.textContent).toContain('Alpha work');
  expect(world.writes().map((sent) => sent.path)).toEqual(['/time/start']);
});

it.each([false, true])('bounds the first task page reads (split %s)', async (split) => {
  vi.stubEnv('VITE_OPS_TASK_SPLIT', String(split));
  const world = timerWorld();
  let release!: () => void;
  const slow = new Promise<void>((resolve) => {
    release = resolve;
  });
  let active = 0;
  let peak = 0;
  let opening = true;
  const first: string[] = [];
  const fetch: typeof globalThis.fetch = async (url, init) => {
    // Count request/response calls separately from the replaceable live stream.
    if (init?.method !== 'POST') return world.fetch(url, init);
    active += 1;
    peak = Math.max(peak, active);
    if (opening) first.push(new URL(String(url), 'http://here').pathname);
    try {
      if (!String(url).endsWith('/task/read')) await slow;
      return await world.fetch(url, init);
    } finally {
      active -= 1;
    }
  };
  const { view } = await timerApp({ ...world, fetch });
  expect(view.find('main [data-task]')?.textContent).toContain('Alpha work');
  await act(vi.dynamicImportSettled);
  opening = false;
  // The sidebar's unread tasks wait until the conversations have answered (#4058).
  expect(first.filter((path) => path.endsWith('/task/unread'))).toEqual([]);
  await act(release);
  await tick();
  expect(active).toBe(0);
  // Leave four of the 16 slots for the live stream and other work in this fixture.
  expect(peak).toBeLessThanOrEqual(12);
  const calls = (path: string) => world.sent.filter((sent) => sent.path === path);
  expect(calls('/task/read')).toHaveLength(1);
  expect(calls('/task/unread')).toHaveLength(1);
  expect(calls('/preference/read').length).toBeGreaterThan(0);
  expect(calls('/preference/read').length).toBeLessThanOrEqual(2);
  expect(calls('/person/list')).toHaveLength(1);
});

it('separates preference reads by client, grant, tab owner and later refresh', async () => {
  let calls = 0;
  const client = (businessKey: string) =>
    new OperationsClient({
      origin: '',
      businessKey,
      signedIn: true,
      fetch: () => Promise.resolve(Response.json({ preferences: { marker: ++calls } })),
    });
  const alpha = client('alpha');
  const first = readOpeningPreferences(alpha, 'one');
  const otherBusiness = readOpeningPreferences(client('bravo'), 'one');
  const otherSession = readOpeningPreferences(client('alpha'), 'one');
  const otherGrant = readOpeningPreferences(alpha, 'two');
  new SessionStore(null).clear();
  const otherOwner = readOpeningPreferences(alpha, 'two');
  await Promise.resolve();
  const refresh = readOpeningPreferences(alpha, 'two');
  const answers = await Promise.all([
    first,
    otherBusiness,
    otherSession,
    otherGrant,
    otherOwner,
    refresh,
  ]);
  expect(answers.map((answer) => 'value' in answer && answer.value.preferences)).toEqual([
    { marker: 1 },
    { marker: 2 },
    { marker: 3 },
    { marker: 4 },
    { marker: 5 },
    { marker: 6 },
  ]);
});
