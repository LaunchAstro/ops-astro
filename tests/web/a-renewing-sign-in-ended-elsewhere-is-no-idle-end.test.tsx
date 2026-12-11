// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
//
// The server refuses a renewal `AUTH_SESSION_EXPIRED` for more than the idle
// end: a session ended from another device, by a second-factor change or a
// password reset, or a copy of the cookie replayed, is refused the same way.
// Only the idle end keeps the drafts and says "no activity for 8 hours"; the
// tab knows it from the idle end the server last answered. A renewable session
// ended while the person is still within it is an ordinary ending: the drafts
// go and the general banner shows, whether the refusal reaches the keeper
// through a business call or through its own renewal, and when it comes as
// the person answers the idle warning. Through the real App over the renewing
// stand-in.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { unmountAll } from './perspective-support.tsx';
import { expectNothingKept, go, open, workInProgress, type View } from './session-end-support.tsx';
import {
  HOUR,
  MINUTE,
  pass,
  renewingMia,
  renewingServer,
  warning,
} from './renewing-tab-support.tsx';

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
});
afterEach(async () => {
  await unmountAll();
  vi.useRealTimers();
  window.sessionStorage.clear();
});

/** The session ended on the server, well inside its idle end: every call of it is refused. */
function endedElsewhere(api: ReturnType<typeof renewingServer>): void {
  api.state.ended = true;
  api.end();
}

/** On sign-in with the general ending: the drafts gone and no idle reason given. */
function anOrdinaryEnding(view: View): void {
  expectNothingKept(view);
  const reason = view.find('[data-reason="session-ended"]')?.textContent ?? '';
  expect(reason).toContain('Your session ended');
  expect(reason).toContain('AUTH_SESSION_EXPIRED');
  expect(reason).not.toContain('no activity for 8 hours');
}

describe('a renewing sign-in ended elsewhere is no idle end', () => {
  it(
    'ended while in use, the next call’s refusal ends the tab as an ordinary ending',
    { timeout: 60_000 },
    async () => {
      const api = renewingServer();
      const { view } = await open('/task/TSK-1', renewingMia, api);
      await workInProgress(view);
      endedElsewhere(api);
      await go('/projects/');
      await pass(1000);
      anOrdinaryEnding(view);
    },
  );

  it(
    'ended while the tab is left alone, its next renewal ends it as an ordinary ending',
    { timeout: 60_000 },
    async () => {
      const api = renewingServer();
      const { view } = await open('/task/TSK-1', renewingMia, api);
      await workInProgress(view);
      endedElsewhere(api);
      // The token is renewed 12 minutes before its hour is up.
      await pass(50 * MINUTE);
      expect(api.renewals().length).toBeGreaterThan(1);
      anOrdinaryEnding(view);
    },
  );

  it(
    'ended while its idle warning shows, the person’s “Stay signed in” meets an ordinary ending',
    { timeout: 60_000 },
    async () => {
      const api = renewingServer();
      const { view } = await open('/task/TSK-1', renewingMia, api);
      await workInProgress(view);
      // Left alone until the warning shows, 4 minutes before the idle end.
      await pass(8 * HOUR - 4 * MINUTE);
      expect(warning(view.host)).not.toBeNull();
      endedElsewhere(api);
      await view.click('[data-idle-warning] button');
      await pass(1000);
      anOrdinaryEnding(view);
    },
  );
});
