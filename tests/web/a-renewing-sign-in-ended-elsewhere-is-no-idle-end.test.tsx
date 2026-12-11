// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
//
// The server refuses a renewal `AUTH_SESSION_IDLE` only for a session it ended
// at its idle end; a session ended from another device, by a second-factor
// change or a password reset, or a copy of the cookie replayed, is refused
// `AUTH_SESSION_EXPIRED`. Only the idle end keeps the drafts and says "no
// activity for 8 hours", and the tab reads which it was from the refusal, never
// from its own clock. A renewable session ended any other way is an ordinary
// ending: the drafts go and the general banner shows, whether the refusal
// reaches the keeper through a business call or through its own renewal, when
// it comes as the person answers the idle warning, in the last minute before
// the idle end, while the laptop slept past the idle end, and after another tab
// of the same sign-in kept the session past this tab's idle end. Through the
// real App over the renewing stand-in.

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

describe('a renewing sign-in ended elsewhere near or past the idle end is no idle end', () => {
  it(
    'ended in the last minute before the idle end, with no input, its renewal at the idle end meets an ordinary ending',
    { timeout: 60_000 },
    async () => {
      const api = renewingServer();
      const { view } = await open('/task/TSK-1', renewingMia, api);
      await workInProgress(view);
      await pass(8 * HOUR - 30_000);
      endedElsewhere(api);
      // The keeper asks the server at the idle end.
      await pass(2 * MINUTE);
      anOrdinaryEnding(view);
    },
  );

  it(
    'ended while the laptop slept past the idle end, the woken tab meets an ordinary ending',
    { timeout: 60_000 },
    async () => {
      const api = renewingServer();
      const { view } = await open('/task/TSK-1', renewingMia, api);
      await workInProgress(view);
      endedElsewhere(api);
      // The laptop closed: the clock moves on and no timer runs meanwhile.
      vi.setSystemTime(Date.now() + 9 * HOUR);
      await go('/projects/');
      await pass(1000);
      anOrdinaryEnding(view);
    },
  );
});

describe('a renewing sign-in kept by another tab, then ended elsewhere, is no idle end', () => {
  it(
    'kept past this tab’s idle end by another tab, then ended elsewhere in the minute before its next ask, it meets an ordinary ending',
    { timeout: 60_000 },
    async () => {
      const api = renewingServer();
      const { view } = await open('/task/TSK-1', renewingMia, api);
      await workInProgress(view);
      await pass(4 * HOUR);
      // Another tab of the same sign-in reports input: the server keeps the session 4 hours longer.
      api.state.activeAt = Math.floor(Date.now() / 1000);
      // This tab asks at its own idle end, is kept, and learns the later one.
      await pass(4 * HOUR + MINUTE);
      expect(warning(view.host)).toBeNull();
      // 30 seconds before the later idle end, when this tab asks again.
      await pass(4 * HOUR - MINUTE - 30_000);
      endedElsewhere(api);
      await pass(2 * MINUTE);
      anOrdinaryEnding(view);
    },
  );
});
