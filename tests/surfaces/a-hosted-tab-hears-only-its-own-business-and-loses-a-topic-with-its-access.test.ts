// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
//
// #1277 PR 3: a hosted tab hears its business's live signals through
// Supabase Realtime, entered as pages enter it (`hubOf` over the client),
// with the real `@supabase/realtime-js` talking to a fake Realtime whose join
// check is the receive policy PR 1 installs (`mayReceive`).
// - Two tabs, one per business: a signal on A's topic reaches tab A only, and
//   a token for B listing an A topic is refused that topic, so B never hears it.
// - A tab whose grant is revoked: after `access`, the re-mint drops the topic,
//   the page hears `closed`, and later signals on that topic reach it no more.
//
// Feature reds: on main the hosted join answers `no-channel` and the hub
// stays on the 30-second floor, hearing nothing.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeRealtime, mayReceive } from '../support/fake-realtime.ts';
import { follower, hostedLive, HOSTED_TIMERS, tabOf } from '../support/hosted-live.ts';

const ALPHA = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const BETA = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const MIA = '11111111-1111-4111-8111-111111111111';
const BO = '22222222-2222-4222-8222-222222222222';
const TASK = '33333333-3333-4333-8333-333333333333';

const run = async (ms: number): Promise<void> => {
  await vi.advanceTimersByTimeAsync(ms);
};

let fake: FakeRealtime;

// eslint-disable-next-line max-lines-per-function -- one fake Realtime, two cases
describe('a hosted tab over Realtime', () => {
  beforeEach(() => {
    vi.useFakeTimers(HOSTED_TIMERS);
    fake = new FakeRealtime().install();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("a signal on one business's topic reaches that business's tab only; another's token is refused it", async () => {
    const alpha = hostedLive({ businessKey: 'alpha', businessId: ALPHA, personId: MIA });
    // Beta's mint is tampered to list alpha's board: the policy refuses the join.
    const beta = hostedLive({
      businessKey: 'beta',
      businessId: BETA,
      personId: BO,
      tampered: [`live:${ALPHA}:board`],
    });
    const tabA = follower(tabOf(alpha, 'alpha'), 'board');
    const tabB = follower(tabOf(beta, 'beta'), 'board');
    await run(5_000);
    expect(fake.held()).toContain(alpha.channel('board'));
    expect(fake.held()).toContain(beta.channel('board'));
    // Alpha's board is held once, by alpha's socket; beta's join of it was refused.
    expect(fake.held().filter((topic) => topic === alpha.channel('board'))).toHaveLength(1);
    expect(
      fake.joins.some(
        (join) => join.topic === alpha.channel('board') && join.token === beta.tokens[0],
      ),
    ).toBe(true);
    expect(mayReceive(beta.tokens[0], alpha.channel('board'), Date.now())).toBe(false);

    const [a, b] = [tabA.count(), tabB.count()];
    fake.broadcast(alpha.channel('board'), 'changed');
    await run(3_500);
    expect(tabA.count()).toBe(a + 1);
    expect(tabB.count()).toBe(b);

    fake.broadcast(beta.channel('board'), 'changed');
    await run(3_500);
    expect(tabA.count()).toBe(a + 1);
    expect(tabB.count()).toBe(b + 1);
    tabA.stop();
    tabB.stop();
  });

  it('a revoked task grant: after `access` the re-mint drops the topic, the page hears closed and nothing after', async () => {
    const alpha = hostedLive({ businessKey: 'alpha', businessId: ALPHA, personId: MIA });
    const beta = hostedLive({ businessKey: 'beta', businessId: BETA, personId: BO });
    const hub = tabOf(alpha, 'alpha');
    const board = follower(hub, 'board');
    const task = follower(hub, `task:${TASK}`);
    const other = follower(tabOf(beta, 'beta'), `task:${TASK}`);
    await run(5_000);
    expect(fake.held()).toContain(alpha.channel(`task:${TASK}`));
    expect(alpha.mints).toHaveLength(1);
    // A signal on the task's channel tells the task's page, not the board.
    const [onBoard, onTask] = [board.count(), task.count()];
    fake.broadcast(alpha.channel(`task:${TASK}`), 'changed');
    await run(3_500);
    expect(task.count()).toBe(onTask + 1);
    expect(board.count()).toBe(onBoard);

    alpha.refuse(`task:${TASK}`);
    fake.broadcast(alpha.channel(`person:${MIA}`), 'access');
    await run(1_000);
    expect(alpha.mints).toHaveLength(2);
    expect(alpha.mints[1]).toStrictEqual(['board', `task:${TASK}`]);
    expect(task.heard).toContain('closed');
    expect(fake.held()).not.toContain(alpha.channel(`task:${TASK}`));
    expect(board.heard).not.toContain('closed');

    const told = task.heard.length;
    const beside = other.heard.length;
    fake.broadcast(alpha.channel(`task:${TASK}`), 'changed');
    await run(5_000);
    expect(task.heard).toHaveLength(told);
    // Beta's page of the same id is another business's topic: never told by alpha's signals.
    expect(other.heard).toHaveLength(beside);
    // The tab left the topic itself and keeps the rest: nothing ended, the board still hears.
    await run(15_000);
    const still = board.count();
    fake.broadcast(alpha.channel('board'), 'changed');
    await run(3_500);
    expect(hub.downSince).toBeNull();
    expect(board.count()).toBe(still + 1);
    board.stop();
    task.stop();
    other.stop();
  });
});
