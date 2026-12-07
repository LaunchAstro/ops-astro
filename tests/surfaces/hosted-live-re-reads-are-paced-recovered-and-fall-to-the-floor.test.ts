// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
//
// #1277 PR 3: how a hosted tab turns Realtime signals into re-reads, entered
// through `hubOf` over the client, with the real `@supabase/realtime-js` and a
// fake Realtime (one business per case; the two-business cases are
// `a-hosted-tab-hears-only-its-own-business-...`).
//
// Feature reds (on main the hosted join is `no-channel` and nothing is heard):
// - a rejoin after a dropped socket re-reads each followed page once;
// - a signal lost on a connected socket is caught at the 240-second re-mint,
//   also when that re-mint falls due while a prompted one is being answered;
// - one signal on two channels serving the board is one re-read, and ten in
//   five seconds are two re-reads in those seconds and one after them;
// - LB-D32: an `inbox` before a `changed` of the same commit tells both;
// - LB-D33: a second commit 100 ms after the first is re-read within 3 s;
// - a `joined` prompt re-mints, joins the new conversation and re-reads;
// - the token never reaches storage, a cookie, the address or the console.
// Regression guards (green on main too): LB-D34, the browser's side of
// rollback: a mint answering a bare 404 (the signing key unset) ends Realtime
// and the page falls to the 30-second floor with the header as hosted pages
// read it today; and a refused socket leaves the floor re-reading at 30 s and
// `downSince` null.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeRealtime } from '../support/fake-realtime.ts';
import { follower, hostedLive, HOSTED_TIMERS, tabOf } from '../support/hosted-live.ts';

const ALPHA = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const MIA = '11111111-1111-4111-8111-111111111111';
const TASK = '33333333-3333-4333-8333-333333333333';
const CLIENT = '44444444-4444-4444-8444-444444444444';
const TALK = '55555555-5555-4555-8555-555555555555';

const run = async (ms: number): Promise<void> => {
  await vi.advanceTimersByTimeAsync(ms);
};

let fake: FakeRealtime;
const alphaTab = () => {
  const hosted = hostedLive({ businessKey: 'alpha', businessId: ALPHA, personId: MIA });
  return { hosted, hub: tabOf(hosted, 'alpha') };
};

// eslint-disable-next-line max-lines-per-function -- one fake Realtime, many cases
describe('a hosted tab paces, recovers and falls back', () => {
  beforeEach(() => {
    vi.useFakeTimers(HOSTED_TIMERS);
    fake = new FakeRealtime().install();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('a rejoin after a dropped socket re-reads each followed page once', async () => {
    const { hub } = alphaTab();
    const board = follower(hub, 'board');
    const task = follower(hub, `task:${TASK}`);
    await run(10_000);
    const [b, t] = [board.count(), task.count()];
    fake.drop();
    await run(20_000);
    expect(fake.held()).toContain(`live:${ALPHA}:board`);
    expect(board.count()).toBe(b + 1);
    expect(task.count()).toBe(t + 1);
    expect(hub.downSince).toBeNull();
    board.stop();
    task.stop();
  });

  it('a signal lost on a connected socket is caught at the 240-second re-mint', async () => {
    const { hosted, hub } = alphaTab();
    const board = follower(hub, 'board');
    await run(10_000);
    const before = board.count();
    fake.dropping = true;
    fake.broadcast(hosted.channel('board'), 'changed');
    fake.dropping = false;
    await run(5_000);
    expect(board.count()).toBe(before);
    await run(240_000);
    expect(hosted.mints.length).toBeGreaterThanOrEqual(2);
    expect(board.count()).toBeGreaterThan(before);
    board.stop();
  });

  it('a scheduled re-mint due while an access re-mint is answered still re-reads every page', async () => {
    const { hosted, hub } = alphaTab();
    const board = follower(hub, 'board');
    const task = follower(hub, `task:${TASK}`);
    await run(239_000);
    const [b, t] = [board.count(), task.count()];
    hosted.slow = 3_000;
    fake.broadcast(hosted.channel(`person:${MIA}`), 'access');
    await run(10_000);
    expect(hosted.mints.length).toBeGreaterThanOrEqual(3);
    expect(hub.downSince).toBeNull();
    expect(board.count()).toBeGreaterThan(b);
    expect(task.count()).toBeGreaterThan(t);
    board.stop();
    task.stop();
  });

  it('one signal on two channels serving the board is one re-read; ten in five seconds are two, then one', async () => {
    const { hosted, hub } = alphaTab();
    hosted.boardAlso.push(hosted.channel(`party:${CLIENT}`));
    const board = follower(hub, 'board');
    await run(10_000);
    const start = board.count();
    fake.broadcast(hosted.channel('board'), 'changed', 'r-one');
    fake.broadcast(hosted.channel(`party:${CLIENT}`), 'changed', 'r-one');
    await run(5_000);
    expect(board.count()).toBe(start + 1);

    const ten = board.count();
    for (let at = 0; at < 10; at += 1) {
      fake.broadcast(hosted.channel(at % 2 === 0 ? 'board' : `party:${CLIENT}`), 'changed');
      // eslint-disable-next-line no-await-in-loop -- one signal every half second
      await run(500);
    }
    expect(board.count()).toBe(ten + 2);
    await run(1_500);
    expect(board.count()).toBe(ten + 3);
    board.stop();
  });

  it("an inbox signal before the same commit's change tells the board both, inbox and changed", async () => {
    const { hosted, hub } = alphaTab();
    const board = follower(hub, 'board');
    await run(10_000);
    const [inbox, changed] = [board.count('inbox'), board.count()];
    fake.broadcast(hosted.channel(`person:${MIA}`), 'inbox', 'r-assign');
    fake.broadcast(hosted.channel('board'), 'changed', 'r-assign');
    await run(3_500);
    expect(board.count('inbox')).toBe(inbox + 1);
    expect(board.count()).toBe(changed + 1);

    // The same while the board waits out its 3 seconds: both kinds kept, both told.
    fake.broadcast(hosted.channel('board'), 'changed', 'r-before');
    await run(100);
    fake.broadcast(hosted.channel(`person:${MIA}`), 'inbox', 'r-again');
    fake.broadcast(hosted.channel('board'), 'changed', 'r-again');
    await run(3_500);
    // Both waited for the same 3 seconds as the change before them: one telling each.
    expect(board.count('inbox')).toBe(inbox + 2);
    expect(board.count()).toBe(changed + 2);
    board.stop();
  });

  it('a second commit 100 ms after the first is re-read within 3 seconds of it', async () => {
    const { hosted, hub } = alphaTab();
    const task = follower(hub, `task:${TASK}`);
    await run(10_000);
    const before = task.count();
    fake.broadcast(hosted.channel(`task:${TASK}`), 'changed', 'r-first');
    await run(100);
    expect(task.count()).toBe(before + 1);
    fake.broadcast(hosted.channel(`task:${TASK}`), 'changed', 'r-second');
    await run(2_950);
    expect(task.count()).toBe(before + 2);
    task.stop();
  });

  it('a joined prompt re-mints, joins the new conversation and re-reads the board', async () => {
    const { hosted, hub } = alphaTab();
    const board = follower(hub, 'board');
    await run(10_000);
    expect(hosted.mints).toHaveLength(1);
    const before = board.count();
    hosted.boardAlso.push(hosted.channel(`conversation:${TALK}`));
    fake.broadcast(hosted.channel(`person:${MIA}`), 'joined');
    await run(1_000);
    expect(hosted.mints).toHaveLength(2);
    expect(fake.held()).toContain(hosted.channel(`conversation:${TALK}`));
    await run(3_000);
    expect(board.count()).toBeGreaterThan(before);
    const joined = board.count();
    fake.broadcast(hosted.channel(`conversation:${TALK}`), 'changed');
    await run(3_500);
    expect(board.count()).toBe(joined + 1);
    board.stop();
  });

  it('a mint answering a bare 404 at the re-mint ends Realtime and leaves the page on the floor, not down', async () => {
    const { hosted, hub } = alphaTab();
    const board = follower(hub, 'board');
    await run(10_000);
    hosted.off = true;
    // Just past the re-mint at 240 s: Realtime left, and nothing said to be down.
    await run(230_500);
    expect(fake.held()).toStrictEqual([]);
    expect(hub.downSince).toBeNull();
    const floor = board.count();
    await run(30_000);
    expect(board.count()).toBeGreaterThan(floor);
    expect(hub.downSince).toBeNull();
    board.stop();
  });

  it('a refused socket leaves the floor re-reading every 30 seconds and the header as today', async () => {
    fake.refusing = true;
    const { hub } = alphaTab();
    const board = follower(hub, 'board');
    await run(29_000);
    expect(board.count()).toBe(0);
    expect(hub.downSince).toBeNull();
    await run(1_500);
    expect(board.count()).toBe(1);
    await run(30_000);
    expect(board.count()).toBe(2);
    expect(hub.downSince).toBeNull();
    board.stop();
  });

  it('the token never reaches storage, a cookie, the address or the console', async () => {
    const said: string[] = [];
    const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((level) =>
      vi.spyOn(console, level).mockImplementation((...parts: unknown[]) => {
        said.push(parts.map(String).join(' '));
      }),
    );
    try {
      const { hosted, hub } = alphaTab();
      const board = follower(hub, 'board');
      await run(10_000);
      fake.broadcast(hosted.channel(`person:${MIA}`), 'access');
      await run(5_000);
      expect(hosted.tokens.length).toBeGreaterThanOrEqual(2);
      const kept = [
        ...Object.values(localStorage),
        ...Object.values(sessionStorage),
        document.cookie,
        window.location.href,
        ...said,
      ].join('\n');
      for (const token of hosted.tokens) expect(kept).not.toContain(token);
      board.stop();
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
  });
});
