// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only

import { expect, it } from 'vitest';
import { freshnessOf } from '../../packages/ui/src/state/freshness.ts';
import { at, personTopic, tab } from './hosted-hub-recovery.ts';

function freshness(streamDownSince: number | null) {
  return freshnessOf(
    {
      lastReadAt: 0,
      denied: false,
      online: true,
      frozenAt: null,
      streamDownSince,
      failingSince: null,
      source: null,
      changedAt: null,
    },
    Date.now(),
    'UTC',
  )?.state;
}

it.each(['access', 'joined', 'expiry'])(
  'a failed %s renewal during a partial join marks the stream down and retries in two seconds',
  async (reason) => {
    const expiry = reason === 'expiry';
    const { hosted, hub, status, signal, board, task, held } = await tab(expiry ? 5 : undefined);
    status(personTopic);
    await at(1000);
    const failedAt = expiry ? 5000 : 1000;
    hosted.down = reason === 'joined';
    hosted.ended = !hosted.down;
    if (!expiry) signal(personTopic, reason);
    await at(failedAt + 1);
    expect(held(personTopic)).toBe(false);
    expect(freshness(hub.downSince)).toBe('catching-up');
    expect(hub.downSince).toBe(failedAt);

    // The API is reachable again but still refuses the session.
    hosted.down = false;
    hosted.ended = true;
    const before = hosted.mints.length;
    await at(failedAt + 1999);
    expect(hosted.mints).toHaveLength(before);
    await at(failedAt + 2000);
    expect(hosted.mints).toHaveLength(before + 1);
    expect(hub.downSince).toBe(failedAt);
    expect(board.reads).toEqual([]);
    expect(task.reads).toEqual([]);
    await at(failedAt + 30_000);
    expect(board.reads).toHaveLength(1);
    expect(task.reads).toEqual(board.reads);
  },
);

it('a bare 404 during a partial join keeps the quiet fallback', async () => {
  const { hosted, hub, status, signal, board, task, held } = await tab();
  status(personTopic);
  await at(1000);
  hosted.off = true;
  signal(personTopic, 'access');
  await at(1001);
  expect(held(personTopic)).toBe(false);
  hosted.off = false;
  await at(31_000);
  expect(hub.downSince).toBeNull();
  expect(hosted.mints).toHaveLength(2);
  expect(board.reads).toHaveLength(1);
  expect(task.reads).toEqual(board.reads);
});
