// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
//
// #3215: a person's membership is removed while their tab renews its sign-in.
// The next renewal is refused 403 `AUTH_NO_MEMBERSHIP`, and that ends the tab
// as an ordinary call's refusal does: once, on the sign-in page, with nothing
// of the business left and no renewal after it. A server that is down ends
// nothing and is asked again. Through the real App over the renewing stand-in.

import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { unmountAll } from './perspective-support.tsx';
import { expectNothingKept, open, workInProgress } from './session-end-support.tsx';
import { MINUTE, pass, renewingMia, renewingServer } from './renewing-tab-support.tsx';

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
});
afterEach(async () => {
  await unmountAll();
  vi.useRealTimers();
  window.sessionStorage.clear();
});

async function working() {
  const api = renewingServer();
  const { view } = await open('/task/TSK-1', renewingMia, api);
  await workInProgress(view);
  return { api, view };
}

it('a membership removed ends the tab at its next renewal, and no renewal follows', async () => {
  const { api, view } = await working();
  api.state.removed = true;
  const before = api.renewals().length;
  // The token is renewed 12 minutes before its hour is up.
  await pass(50 * MINUTE);
  expect(api.renewals()).toHaveLength(before + 1);
  expectNothingKept(view);
  expect(view.find('[data-reason="session-ended"]')?.textContent).toContain('AUTH_NO_MEMBERSHIP');
  await pass(10 * MINUTE);
  expect(api.renewals(), 'asked every 30 seconds without end').toHaveLength(before + 1);
}, 60_000);

it('a server that is down ends nothing: the renewal is asked again and the work stays', async () => {
  const { api, view } = await working();
  const before = api.renewals().length;
  api.state.down = true;
  await pass(50 * MINUTE);
  expect(api.renewals().length).toBeGreaterThan(before + 1);
  expect(view.find('#signin-email')).toBeNull();
  api.state.down = false;
  await pass(MINUTE);
  const asked = api.renewals().length;
  await pass(5 * MINUTE);
  expect(api.renewals(), 'renewed, so nothing is due').toHaveLength(asked);
  expect(view.find('#signin-email')).toBeNull();
}, 60_000);
