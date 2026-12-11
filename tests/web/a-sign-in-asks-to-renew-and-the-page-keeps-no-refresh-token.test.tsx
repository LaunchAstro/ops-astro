// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
//
// The sign-in page asks the API for a renewable sign-in, through the real App
// over a stand-in API: the trade says `renewable` and names the business the
// server found, with the password grant's refresh token only when no code step
// kept one on the server. The tab keeps no refresh token anywhere, and a
// server that does not renew leaves the tab on today's cookie, never renewing.

import { afterEach, describe, expect, it } from 'vitest';
import { unmountAll } from './perspective-support.tsx';
import { settle } from './mp-2-1-support.tsx';
import { MIA, open, signIn } from './session-end-support.tsx';
import { REFRESH_CANARY, renewingServer, SESSION_ID } from './renewing-tab-support.tsx';

afterEach(async () => {
  await unmountAll();
  window.sessionStorage.clear();
});

const trades = (api: ReturnType<typeof renewingServer>) =>
  api.sent.filter((one) => one.to === '/api/session').map((one) => one.body);

describe('a sign-in asks to renew, and the page keeps no refresh token', () => {
  it('with no code, the trade carries the grant’s refresh token once, and the tab keeps none', async () => {
    const api = renewingServer();
    const { view } = await open('/sign-in', {}, api);
    await signIn(view, MIA.email, 'alpha', api);
    expect(trades(api)).toStrictEqual([
      { renewable: true, businessKey: 'alpha', refreshToken: REFRESH_CANARY },
    ]);
    const kept = JSON.parse(window.sessionStorage.getItem('ops-astro.session') ?? 'null');
    expect(kept).toMatchObject({ businessKey: 'alpha', sessionId: SESSION_ID, renewable: true });
    expect(JSON.stringify({ ...window.sessionStorage })).not.toContain(REFRESH_CANARY);
    expect(JSON.stringify({ ...window.localStorage })).not.toContain(REFRESH_CANARY);
    expect(view.text()).not.toContain(REFRESH_CANARY);
  });

  it('with a code, the code step asks to keep the refresh token, and the trade sends none', async () => {
    const api = renewingServer({ code: true });
    const { view } = await open('/sign-in', {}, api);
    await signIn(view, MIA.email, 'alpha', api);
    await view.type('form.signin__form .field input', '123456');
    await view.click('form.signin__form button[type="submit"]');
    await settle();
    const factor = api.sent.filter((one) => one.to.endsWith('/api/session/factor'));
    expect(factor.map((one) => one.body)).toStrictEqual([{ code: '123456', renewable: true }]);
    expect(trades(api)).toStrictEqual([{ renewable: true, businessKey: 'alpha' }]);
    expect(JSON.parse(window.sessionStorage.getItem('ops-astro.session') ?? 'null')).toMatchObject({
      renewable: true,
    });
  });

  it('a server that does not renew leaves today’s cookie, and the tab asks for no renewal', async () => {
    const api = renewingServer({ renews: false });
    const { view } = await open('/sign-in', {}, api);
    await signIn(view, MIA.email, 'alpha', api);
    const kept = JSON.parse(window.sessionStorage.getItem('ops-astro.session') ?? 'null');
    expect(kept).toMatchObject({ businessKey: 'alpha', sessionId: SESSION_ID });
    expect(kept).not.toHaveProperty('renewable');
    expect(api.renewals()).toStrictEqual([]);
    expect(JSON.stringify({ ...window.sessionStorage })).not.toContain(REFRESH_CANARY);
  });
});
