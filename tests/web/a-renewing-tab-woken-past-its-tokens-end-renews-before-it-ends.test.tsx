// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
//
// A renewable sign-in's token runs out every hour, and the server refuses a
// call made with it `AUTH_SESSION_EXPIRED` while the session goes on. A tab
// asleep past its token's end (a closed laptop: the clock moves, no timer
// runs) wakes to a call refused so. The tab asks the server to renew first and
// ends only when the renewal says the session ended: woken well inside the
// idle end, it renews and stays signed in; through a renewal outage past the
// token's end it stays signed in and asks again; woken past the idle end it
// signs out as an idle end, the drafts kept, even with input it typed before
// the laptop closed and never reported: woken just past the idle end, or a
// whole night later, when that input is older than the server takes. Through
// the real App over the renewing stand-in.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { unmountAll } from './perspective-support.tsx';
import { go, open, TITLES, type View } from './session-end-support.tsx';
import { HOUR, input, MINUTE, pass, renewingMia, renewingServer } from './renewing-tab-support.tsx';

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
});
afterEach(async () => {
  await unmountAll();
  vi.useRealTimers();
  window.sessionStorage.clear();
});

const signedIn = (view: View): boolean => view.find('#signin-email') === null;

/** The laptop closed for `ms`: the page's clock moves on and no timer runs meanwhile. */
function asleepFor(ms: number): void {
  vi.setSystemTime(Date.now() + ms);
}

describe('a renewing tab woken past its token’s end renews before it ends', () => {
  it('asleep 70 minutes, a read refused for the run-out token renews the sign-in, which stays', async () => {
    const api = renewingServer();
    const { view } = await open('/projects/', renewingMia, api);
    const before = api.state.tokenEndsAt;
    asleepFor(70 * MINUTE);
    await go('/task/TSK-1');
    await pass(1000);
    expect(signedIn(view)).toBe(true);
    // The renewal handed a new token past the old one's end.
    expect(api.state.tokenEndsAt).toBeGreaterThan(before);
    expect(api.state.ended).toBe(false);
    await go('/projects/');
    await go('/task/TSK-1');
    expect(view.host.textContent).toContain(TITLES['alpha']);
    expect(signedIn(view)).toBe(true);
  });

  it('through a renewal outage past the token’s end it stays signed in and asks again', async () => {
    const api = renewingServer();
    const { view } = await open('/projects/', renewingMia, api);
    api.state.down = true;
    await pass(HOUR + 15 * MINUTE);
    await go('/task/TSK-1');
    await pass(1000);
    expect(signedIn(view)).toBe(true);
    const asked = api.renewals().length;
    await pass(MINUTE);
    expect(api.renewals().length).toBeGreaterThan(asked);
    api.state.down = false;
    await pass(MINUTE);
    await go('/projects/');
    await go('/task/TSK-1');
    expect(view.host.textContent).toContain(TITLES['alpha']);
    expect(signedIn(view)).toBe(true);
  });

  it('asleep past the idle end, the renewal says ended and the tab signs out as an idle end', async () => {
    const api = renewingServer();
    const { view } = await open('/projects/', renewingMia, api);
    asleepFor(8 * HOUR + 10 * MINUTE);
    await go('/task/TSK-1');
    await pass(1000);
    expect(signedIn(view)).toBe(false);
    expect(view.host.textContent).toContain('no activity for 8 hours');
  });
});

describe('a renewing tab woken past the idle end with input it never reported', () => {
  it.each([
    ['woken just past the idle end', 8 * HOUR - 3 * MINUTE],
    ['woken a night later', 16 * HOUR],
  ])(
    'with input typed before the laptop closed and never reported, %s it signs out as an idle end',
    async (_, asleep) => {
      const api = renewingServer();
      const { view } = await open('/projects/', renewingMia, api);
      // Reported at once; a second key 5 minutes on waits for the next report.
      await input('keydown');
      await pass(5 * MINUTE);
      await input('keydown');
      asleepFor(asleep);
      await go('/task/TSK-1');
      await pass(1000);
      expect(signedIn(view)).toBe(false);
      expect(view.host.textContent).toContain('no activity for 8 hours');
    },
  );
});
