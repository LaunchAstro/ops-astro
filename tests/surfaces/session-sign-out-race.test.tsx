// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only

import { useState, type ReactElement } from 'react';
import { describe, expect, it } from 'vitest';
import { App } from '../../apps/web/src/App.tsx';
import { SessionStore } from '../../apps/web/src/session/token.ts';
import { SESSION_PATH } from '../../packages/core-wire/src/index.ts';
import { mount, settle } from './mount.tsx';
import { sessionIdFor, signInStandIn } from '../web/sign-in-stand-in.ts';

const answer = (body: unknown) =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });

function Page(props: {
  readonly sessions: SessionStore;
  readonly fetch: typeof globalThis.fetch;
}): ReactElement {
  const [path, setPath] = useState('/projects/');
  return (
    <App
      path={path}
      navigate={setPath}
      sessions={props.sessions}
      gotrueUrl="http://identity.invalid"
      apiOrigin=""
      fetch={props.fetch}
      storage={null}
    />
  );
}

// eslint-disable-next-line max-lines-per-function -- one sign-out and the next sign-in, read as one case
describe('S0-6 session cookie', () => {
  it('a delayed sign-out cannot clear the next person’s session', async () => {
    const sessions = new SessionStore(null);
    sessions.set({ portal: null, businessKey: 'alpha', email: 'first@example.test' });
    let cookie: string | null = 'first-person-token';
    let finishOldSignOut: (() => void) | undefined;
    const own = (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const url = String(input);
      if (url === `${SESSION_PATH}/end`) {
        return await new Promise<Response>((resolve) => {
          finishOldSignOut = () => {
            cookie = null;
            resolve(answer({ ok: true }));
          };
        });
      }
      if (url.startsWith('http://identity.invalid/token')) {
        return answer({ access_token: 'ops-astro-test-only-second-person-token' });
      }
      if (url === SESSION_PATH) {
        const headers = new Headers(init?.headers);
        cookie = headers.get('authorization')?.replace('Bearer ', '') ?? null;
        return answer({ ok: true, session: sessionIdFor('second-person-session') });
      }
      if (url.includes('/person/list')) return answer({ ok: true, persons: [] });
      if (url.includes('/task/board')) return answer({ ok: true, tasks: [] });
      return answer({ ok: true });
    }) as typeof globalThis.fetch;
    // The second person's one business is Alpha.
    const { fetch } = signInStandIn(own, { 'second@example.test': 'alpha' });

    const page = await mount(<Page sessions={sessions} fetch={fetch} />);
    // Sign out from the person menu (C23), the header's one place for it.
    await settle();
    await page.click('.appbar .who__trigger');
    await page.click('.who__menu button[role="menuitem"]');
    expect(finishOldSignOut).toBeDefined();
    expect(page.find('#signin-email')).not.toBeNull();

    await page.type('#signin-email', 'second@example.test');
    await page.type('#signin-password', 'password');
    await page.click('form.signin__form button[type="submit"]');
    await settle();
    expect(sessions.session?.email).toBe('second@example.test');
    expect(cookie).toBe('ops-astro-test-only-second-person-token');

    finishOldSignOut?.();
    await settle();
    expect(cookie).toBe('ops-astro-test-only-second-person-token');
    await page.unmount();
  });
});
