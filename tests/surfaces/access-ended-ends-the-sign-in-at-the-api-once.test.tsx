// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
//
// #4145: when the API answers that a person's access has ended, the tab asks it to end that
// sign-in too, as only the API can clear its cookie. Once per ended session, however many calls
// were refused; each call names that session; and a refusal of it changes nothing the person reads.
// The real cookie going is ND1's to show (`tests/browser/cases-c58-no-draft.mjs`).

import { afterEach, describe, expect, it } from 'vitest';
import { useState, type ReactElement } from 'react';
import { App } from '../../apps/web/src/App.tsx';
import { SessionStore } from '../../apps/web/src/session/token.ts';
import { sessionIdFor } from '../web/sign-in-stand-in.ts';
import { mount, settle, type Mounted } from './mount.tsx';

const ID = sessionIdFor('the-ended-sign-in');
const SESSION = { portal: null, sessionId: ID, businessKey: 'alpha', email: 'mia@alpha.local' };
const SIGN_OUT = '/api/b/alpha/account/sessions/sign-out';
const END = '/api/session/end';

const json = (body: unknown, status: number): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const refusal = (code: string, status: number): Response =>
  json({ refused: true, code, names: [], fixes: [] }, status);

interface Call {
  readonly path: string;
  readonly session: string | null;
}

/** The API: `answer` for the page's own calls, `cleanup` for the two that end the sign-in. */
function api(answer: (path: string) => Response, cleanup: () => Promise<Response>) {
  const calls: Call[] = [];
  const fetch = ((input: string | URL, init?: RequestInit) => {
    const path = String(input);
    calls.push({ path, session: new Headers(init?.headers).get('x-ops-astro-session') });
    return path === SIGN_OUT || path === END ? cleanup() : Promise.resolve(answer(path));
  }) as typeof globalThis.fetch;
  return { fetch, calls };
}

function Harness(props: {
  readonly sessions: SessionStore;
  readonly fetch: typeof globalThis.fetch;
}): ReactElement {
  const [path, setPath] = useState('/task/TSK-1');
  return (
    <App
      path={path}
      navigate={setPath}
      sessions={props.sessions}
      gotrueUrl="http://identity.invalid"
      apiOrigin=""
      fetch={props.fetch}
      storage={window.sessionStorage}
    />
  );
}

const live: Mounted[] = [];

async function opened(served: ReturnType<typeof api>): Promise<Mounted> {
  window.sessionStorage.setItem('ops-astro.session', JSON.stringify(SESSION));
  const sessions = new SessionStore(window.sessionStorage);
  const view = await mount(<Harness sessions={sessions} fetch={served.fetch} />);
  live.push(view);
  for (let turn = 0; turn < 6; turn += 1) {
    // Each turn lets the answers of the one before be read.
    // oxlint-disable-next-line no-await-in-loop
    await settle();
  }
  return view;
}

const endings = (calls: readonly Call[]): readonly Call[] =>
  calls.filter(({ path }) => path === SIGN_OUT || path === END);
const ONCE = [
  { path: SIGN_OUT, session: ID },
  { path: END, session: ID },
];
const ok = (): Promise<Response> => Promise.resolve(json({ ok: true }, 200));

afterEach(async () => {
  await Promise.all(live.splice(0).map((view) => view.unmount()));
  window.localStorage.clear();
  window.sessionStorage.clear();
});

describe('a session ended by an access ending', () => {
  it('ends its sign-in at the API once, by name, however many calls were refused', async () => {
    const served = api(() => refusal('AUTH_ACCESS_ENDED', 403), ok);
    const view = await opened(served);
    expect(served.calls.length - endings(served.calls).length).toBeGreaterThan(1);
    expect(endings(served.calls)).toEqual(ONCE);
    expect(view.find('[data-code="AUTH_ACCESS_ENDED"]')).not.toBeNull();
  });

  it('does the same when a person served before has no membership any more', async () => {
    // The first call is answered as a member's (a scope not held), every later one as a stranger's.
    let answered = 0;
    const served = api(() => {
      answered += 1;
      return refusal(answered === 1 ? 'SCOPE_NOT_GRANTED' : 'AUTH_NO_MEMBERSHIP', 403);
    }, ok);
    const view = await opened(served);
    expect(view.find('[data-code="AUTH_NO_MEMBERSHIP"]')).not.toBeNull();
    expect(endings(served.calls)).toEqual(ONCE);
  });

  it.each([
    ['refused', () => Promise.resolve(refusal('AUTH_ACCESS_ENDED', 403))],
    ['lost', () => Promise.reject(new Error('offline'))],
  ])('keeps the notice and tries no more when that ending is %s', async (_, cleanup) => {
    const served = api(() => refusal('AUTH_ACCESS_ENDED', 403), cleanup);
    const view = await opened(served);
    expect(endings(served.calls)).toEqual(ONCE);
    expect(view.all('[data-reason="session-ended"]')).toHaveLength(1);
    expect(view.text()).toContain('Your access has ended');
  });

  it('asks nothing more after an expired session, whose cookie went with the answer', async () => {
    const served = api(() => refusal('AUTH_SESSION_EXPIRED', 401), ok);
    const view = await opened(served);
    expect(view.find('[data-code="AUTH_SESSION_EXPIRED"]')).not.toBeNull();
    expect(endings(served.calls)).toEqual([]);
  });
});
