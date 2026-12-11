// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
//
// A renewable sign-in left 8 hours with no input ends, through the real App
// over a stand-in API: after its warning, the tab asks the server, which ends
// it, and the tab goes to sign-in saying so. The unsaved task draft is kept in
// the tab for the same person in the same business, and comes back when they
// sign in again; another person signing in never sees it, and a sign-out
// still drops it and gives the renewable cookie back.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { unmountAll } from './perspective-support.tsx';
import { settle } from './mp-2-1-support.tsx';
import {
  DRAFT_PREFIX,
  draftKeys,
  expectFreshStart,
  expectNothingKept,
  go,
  MIA,
  open,
  signIn,
  workInProgress,
  type View,
} from './session-end-support.tsx';
import { HOUR, MINUTE, pass, renewingMia, renewingServer } from './renewing-tab-support.tsx';

const CANARY = 'alpha-draft-canary';

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
});
afterEach(async () => {
  await unmountAll();
  vi.useRealTimers();
  window.sessionStorage.clear();
});

/** The draft typed, then 8 hours and a minute with no input: the tab is on sign-in. */
async function idleOut(view: View): Promise<void> {
  await workInProgress(view);
  await pass(8 * HOUR + MINUTE);
  expect(view.find('#signin-email')).not.toBeNull();
}

describe('an idle end keeps the draft for the same person only', () => {
  it(
    'the tab signs out after the idle end, says why, and keeps the draft for the same person',
    { timeout: 60_000 },
    async () => {
      const api = renewingServer();
      const { view } = await open('/task/TSK-1', renewingMia, api);
      await idleOut(view);
      expect(view.find('[data-reason="session-ended"]')?.textContent).toContain(
        'no activity for 8 hours',
      );
      expect(draftKeys()).toStrictEqual([`${DRAFT_PREFIX}alpha:mia@alpha.local`]);
      expect(view.text()).not.toContain(CANARY);
      await signIn(view, MIA.email, 'alpha', api);
      await go('/task/TSK-1');
      await view.click('[data-panel-door="open"]');
      await settle();
      await view.click('[data-panel-head="new"]');
      expect(view.host.querySelector<HTMLInputElement>('#panel-draft-name')?.value).toBe(CANARY);
    },
  );

  it('another person signing in after the idle end never sees the draft', async () => {
    const api = renewingServer();
    const { view } = await open('/task/TSK-1', renewingMia, api);
    await idleOut(view);
    await signIn(view, 'noah@alpha.local', 'alpha', api);
    expect(draftKeys()).toStrictEqual([]);
    expect(JSON.stringify({ ...window.sessionStorage })).not.toContain(CANARY);
    await expectFreshStart(view);
  });
});

describe('an idle end’s draft is no other business’s, and a sign-out drops it', () => {
  it('the same person in another business never sees it', async () => {
    const api = renewingServer();
    const { view } = await open('/task/TSK-1', renewingMia, api);
    await idleOut(view);
    await signIn(view, MIA.email, 'bravo', api);
    expect(draftKeys()).toStrictEqual([]);
    expect(JSON.stringify({ ...window.sessionStorage })).not.toContain(CANARY);
  });

  it('a sign-out drops the draft and gives the renewable cookie back', async () => {
    const api = renewingServer();
    const { view } = await open('/task/TSK-1', renewingMia, api);
    await workInProgress(view);
    await view.click('.appbar .who__trigger');
    await view.click('.who__menu button[role="menuitem"]');
    await settle();
    expectNothingKept(view);
    // The sign-out waits up to 2 seconds for `session.end`, which this stand-in never answers.
    await pass(3000);
    expect(api.sent.map((one) => one.to)).toContain('/api/b/alpha/account/sessions/renew/end');
  });
});
