// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment jsdom
//
// The Agent drawer through an address no route matches, in the real App. A
// first question whose answer was lost keeps its identity: the drawer stays
// mounted under the same grant key (business, person, session), so after a
// wrong link and back the same question resends under its first operation id
// and the register makes one conversation of it. On the unmatched address
// nothing is asked from the address: no new question goes, and a held
// question's resend presents its first request and nothing of the address,
// which here looks like another business's task. Nothing of the attempt is
// stored. The key's session part is the count of session endings: a renewal
// keeps it, a sign-out or a session the API ended moves it, as does another
// person, and then nothing is remembered.

import { act, useState, type ReactElement } from 'react';
import { afterEach, expect, it } from 'vitest';
import { App } from '../../apps/web/src/App.tsx';
import { useLastRoute } from '../../apps/web/src/assistant/last-route.ts';
import type { RouteId } from '../../apps/web/src/routes.ts';
import { grantKeyOf, SessionStore, type Session } from '../../apps/web/src/session/token.ts';
import { mount, settle, type Mounted } from '../surfaces/mount.tsx';
import { press } from '../surfaces/mp-7-11-drawer-fixtures.tsx';
import { MIA as SIGNING_IN, go as goTo, open, signIn } from './session-end-support.tsx';

const MIA: Session = {
  portal: null,
  businessKey: 'alpha',
  email: 'mia@alpha.local',
  sessionId: 'mia-session',
};
const QUESTION = 'What is open this week?';
const ELSEWHERE = '/bravo-business/task/BRV-9';

function memory(): Storage {
  const values = new Map<string, string>();
  return {
    get length() {
      return values.size;
    },
    clear: () => {
      values.clear();
    },
    key: (index) => [...values.keys()][index] ?? null,
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => {
      values.set(key, value);
    },
    removeItem: (key) => {
      values.delete(key);
    },
  };
}

/** The register: the first start is committed and its answer lost; a known id replays its answer. */
function register() {
  const starts: { readonly operationId: string; readonly body: string }[] = [];
  const committed = new Set<string>();
  const fetch: typeof globalThis.fetch = async (input, init) => {
    await Promise.resolve();
    const path = String(input);
    if (!path.includes('/conversation/start')) return Response.json({}, { status: 503 });
    const body = String(init?.body ?? '{}');
    const operationId = String((JSON.parse(body) as Record<string, unknown>)['operationId']);
    starts.push({ operationId, body });
    if (!committed.has(operationId)) {
      committed.add(operationId);
      throw new TypeError('the answer was lost on the way back');
    }
    return Response.json({
      ok: true,
      recordId: '',
      revision: 0,
      detail: { conversationId: '44444444-4444-4444-8444-444444444444' },
      reply: { answered: true, messageId: 'm1', body: 'Two tasks.', cites: [] },
    });
  };
  return { starts, fetch, ids: () => new Set(starts.map((one) => one.operationId)) };
}

type Register = ReturnType<typeof register>;

function appAt(path: string, w: Register, sessions: SessionStore, storage: Storage): ReactElement {
  return (
    <App
      path={path}
      navigate={() => {}}
      sessions={sessions}
      gotrueUrl="http://identity.invalid"
      apiOrigin=""
      fetch={w.fetch}
      storage={storage}
    />
  );
}

async function opened(w: Register) {
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1920 });
  const storage = memory();
  const sessions = new SessionStore(storage);
  sessions.set(MIA);
  const page = await mount(appAt('/projects/', w, sessions, storage));
  await page.click('.dock__tab[data-panel="ai"]');
  const go = async (path: string) => {
    await page.render(appAt(path, w, sessions, storage));
    await settle();
  };
  return { page, storage, go };
}

async function ask(page: Mounted, text: string): Promise<void> {
  await page.type('[data-assistant="input"]', text);
  await press(page, '[data-assistant="input"]', 'Enter');
  await settle();
  await settle();
}

afterEach(() => {
  document.body.innerHTML = '';
  window.sessionStorage.clear();
});

it('a lost first question resends under its first id after an unmatched address and back', async () => {
  const w = register();
  const { page, go } = await opened(w);
  await ask(page, QUESTION);
  expect(w.starts, 'setup: the first start went and its answer was lost').toHaveLength(1);

  await go(ELSEWHERE);
  expect(page.find('[data-assistant="input"]'), 'the drawer stays mounted').not.toBeNull();
  await go('/projects/');
  await ask(page, QUESTION);

  expect(w.starts).toHaveLength(2);
  expect(w.ids().size, 'one durable question').toBe(1);
});

it('on an unmatched address no new question goes, and a resend sends nothing of the address', async () => {
  const w = register();
  const { page, go } = await opened(w);
  await ask(page, QUESTION);
  await go(ELSEWHERE);

  await ask(page, 'A new question here');
  expect(w.starts, 'a new question is not sent').toHaveLength(1);
  expect(page.text()).toContain('is not a page of the app');

  await ask(page, QUESTION);
  expect(w.starts).toHaveLength(2);
  expect(w.starts[1]?.operationId).toBe(w.starts[0]?.operationId);
  expect(w.starts[1]?.body).toBe(w.starts[0]?.body);
  expect(w.starts[1]?.body).not.toContain('BRV-9');
  expect(w.starts[1]?.body).not.toContain('bravo-business');
});

/** Every value a storage holds, one per line. */
const kept = (s: Storage): string =>
  Array.from({ length: s.length }, (_, i) => s.getItem(s.key(i) ?? '') ?? '').join('\n');

/** A setter's stand-in until the probe mounts. */
const NOTHING = (): void => {};

it('nothing of the held attempt is stored', async () => {
  const w = register();
  const { page, storage } = await opened(w);
  await ask(page, QUESTION);
  const id = w.starts[0]?.operationId ?? 'none';
  for (const where of [storage, window.localStorage, window.sessionStorage]) {
    expect(kept(where)).not.toContain(id);
    expect(kept(where)).not.toContain(QUESTION);
  }
});

it("the key's session part survives a renewal and moves at every ending; another person moves it", () => {
  const storage = memory();
  const sessions = new SessionStore(storage);
  sessions.set(MIA);
  const first = grantKeyOf(MIA);
  expect(grantKeyOf({ ...MIA }), 'a renewal keeps the session').toBe(first);
  sessions.clear();
  expect(grantKeyOf(MIA), 'a sign-out or an ended session moves it').not.toBe(first);
  expect(grantKeyOf({ ...MIA, email: 'noah@alpha.local' })).not.toBe(grantKeyOf(MIA));
});

it('the drawer remembers its route only under its own key', async () => {
  let seen: RouteId | null = null;
  let move: (next: { readonly route: RouteId | null; readonly key: string }) => void = NOTHING;
  function Probe(): ReactElement {
    const [at, setAt] = useState<{ readonly route: RouteId | null; readonly key: string }>({
      route: 'agency:projects-board',
      key: 'alpha:mia:1',
    });
    move = setAt;
    seen = useLastRoute(at.route, at.key);
    return <p />;
  }
  await mount(<Probe />);
  await act(() => move({ route: null, key: 'alpha:mia:1' }));
  expect(seen, 'unmatched under the same key: the last route').toBe('agency:projects-board');
  await act(() => move({ route: null, key: 'alpha:ned:2' }));
  expect(seen, 'another key remembers nothing').toBeNull();
});

const AGENT_TAB = '.dock__tab[data-panel="ai"]';

/** Sign in from the sign-in page, in the App that drew it, back to the address held there. */
async function signedInTo(address: string) {
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1920 });
  const code = 'AUTH_SESSION_EXPIRED';
  const held = JSON.stringify({ address, businessKey: 'alpha', code });
  const { view } = await open('/sign-in', { 'ops-astro.return-to': held });
  expect(view.find('#signin-email'), 'setup: the sign-in page').not.toBeNull();
  await signIn(view, SIGNING_IN.email, 'alpha');
  expect(view.find('#signin-email'), 'signed in').toBeNull();
  return view;
}

it('signing in from the sign-in page to a page of the app draws it with the drawer', async () => {
  const view = await signedInTo('/projects/');
  await view.click(AGENT_TAB);
  expect(view.find('[data-assistant="input"]')).not.toBeNull();
});

it('signing in from the sign-in page to an unmatched address draws no drawer until a page is opened', async () => {
  const view = await signedInTo(ELSEWHERE);
  expect(view.find('[data-outcome="not-found"]')).not.toBeNull();
  await view.click(AGENT_TAB);
  expect(view.find('[data-assistant="input"]'), 'nothing to ask about here').toBeNull();
  await goTo('/projects/');
  expect(view.find('[data-assistant="input"]'), 'the drawer asked for, on a page').not.toBeNull();
});
