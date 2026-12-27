// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
//
// A renewable sign-in in use stays signed in, through the real App over a
// stand-in API that ends a session 8 hours after its latest reported input:
// the tab renews its token before it runs out, reports mouse and key input at
// most every 10 minutes, and 5 minutes before the idle end shows a warning
// whose button, or any mouse or key input, resets the idle time. Before any
// end the tab asks the server, so input in another tab keeps it, and a
// server that does not answer never signs anybody out.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { unmountAll } from './perspective-support.tsx';
import { open, type View } from './session-end-support.tsx';
import {
  HOUR,
  input,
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

const signedIn = (view: View): boolean => view.find('#signin-email') === null;
const reported = (api: ReturnType<typeof renewingServer>) =>
  api.renewals().filter((one) => 'inputSecondsAgo' in one.body);

describe('a renewing tab warns five minutes before the idle end', () => {
  it('renews its token while idle, reports no input, and warns at 7 h 55 min with a button', async () => {
    const api = renewingServer();
    const { view } = await open('/projects/', renewingMia, api);
    await pass(7 * HOUR + 54 * MINUTE);
    expect(signedIn(view)).toBe(true);
    expect(warning(view.host)).toBeNull();
    expect(api.renewals().length).toBeGreaterThanOrEqual(8);
    expect(reported(api)).toStrictEqual([]);
    await pass(MINUTE);
    expect(warning(view.host)?.textContent).toContain('Stay signed in');
  });

  // A walk of its own: with the 8 hours above in one case, a busy machine ran out of its time.
  it('the button resets the idle time: 7 h 54 min on, no warning and still signed in', async () => {
    const api = renewingServer();
    api.state.activeAt -= (7 * HOUR + 50 * MINUTE) / 1000;
    const { view } = await open('/projects/', renewingMia, api);
    expect(warning(view.host)).toBeNull();
    await pass(5 * MINUTE);
    expect(warning(view.host)).not.toBeNull();
    await view.click('[data-idle-warning] button');
    expect(reported(api).map((one) => one.body)).toStrictEqual([{ inputSecondsAgo: 0 }]);
    expect(warning(view.host)).toBeNull();
    await pass(7 * HOUR + 54 * MINUTE);
    expect(warning(view.host)).toBeNull();
    expect(signedIn(view)).toBe(true);
  });

  it.each(['keydown', 'mousemove'] as const)(
    'a %s during the warning resets the idle time as the button does',
    async (kind) => {
      const api = renewingServer();
      const { view } = await open('/projects/', renewingMia, api);
      await pass(7 * HOUR + 55 * MINUTE);
      expect(warning(view.host)).not.toBeNull();
      await input(kind);
      await pass(1000);
      expect(reported(api).map((one) => one.body)).toStrictEqual([{ inputSecondsAgo: 0 }]);
      expect(warning(view.host)).toBeNull();
      await pass(10 * MINUTE);
      expect(signedIn(view)).toBe(true);
    },
  );
});

describe('a renewing tab in use, or used in another tab, stays signed in', () => {
  it('input in use is reported at most every 10 minutes, and keeps the warning away', async () => {
    const api = renewingServer();
    const { view } = await open('/projects/', renewingMia, api);
    await pass(HOUR);
    await input('mousemove');
    await pass(MINUTE);
    await input('keydown');
    await pass(8 * MINUTE);
    await input('mousemove');
    await pass(1000);
    expect(reported(api)).toHaveLength(1);
    await pass(MINUTE);
    await input('keydown');
    await pass(1000);
    expect(reported(api)).toHaveLength(2);
    // Last reported at about 1 h 10 min: the idle end is about 9 h 10 min, so no warning at 8 h.
    await pass(6 * HOUR + 50 * MINUTE);
    expect(warning(view.host)).toBeNull();
    expect(signedIn(view)).toBe(true);
    await pass(HOUR + 5 * MINUTE);
    expect(warning(view.host)).not.toBeNull();
  });

  it('at the idle end the tab asks the server first: input in another tab keeps it', async () => {
    const api = renewingServer();
    const { view } = await open('/projects/', renewingMia, api);
    await pass(7 * HOUR + 56 * MINUTE);
    expect(warning(view.host)).not.toBeNull();
    // Another tab of the same sign-in reported input; this tab has had none.
    api.state.activeAt = Math.floor(Date.now() / 1000);
    await pass(5 * MINUTE);
    expect(signedIn(view)).toBe(true);
    expect(warning(view.host)).toBeNull();
  });

  it('a server that does not answer at the idle end signs nobody out', async () => {
    const api = renewingServer();
    const { view } = await open('/projects/', renewingMia, api);
    await pass(7 * HOUR + 59 * MINUTE);
    api.state.down = true;
    await pass(10 * MINUTE);
    expect(signedIn(view)).toBe(true);
    expect(warning(view.host)).not.toBeNull();
  });
});
