// SPDX-License-Identifier: AGPL-3.0-only
//
// The session-end harness: the real App on the tab's storage with a stand-in
// API. Alpha and Bravo hold unrelated tasks with the same key, TSK-1.
import { act, useState, type ReactElement } from 'react';
import { expect } from 'vitest';
import { App } from '../../apps/web/src/App.tsx';
import { SessionStore } from '../../apps/web/src/session/token.ts';
import { task } from './task-page-stub.tsx';
import { json, mount } from './perspective-support.tsx';
import { settle } from './mp-2-1-support.tsx';
import { sessionIdFor, signInStandIn } from './sign-in-stand-in.ts';
export const TITLES: Readonly<Record<string, string>> = {
  alpha: 'Alpha launch brief',
  bravo: 'Bravo unrelated task',
};
const CANARY = 'alpha-draft-canary';
export const MIA = { portal: null, businessKey: 'alpha', email: 'mia@alpha.local' };
export const DRAFT_PREFIX = 'ops-astro.task-draft.';
const OPEN_PREFIX = 'ops-astro.task-open.';
const silent = (): Promise<Response> =>
  new Promise<Response>(() => {
    /* never answers */
  });
/** Alpha and Bravo, each with its own TSK-1; every business call refused once `end` is called. */
export function server(taskReply?: Response) {
  let ended = false;
  const requests: { readonly to: string; readonly body: unknown }[] = [];
  const answer = (at: string): Promise<Response> | Response => {
    if (at.startsWith('http://identity.invalid/token')) {
      ended = false;
      return json({ access_token: 'fresh-token' });
    }
    if (at === '/api/session') return json({ ok: true, session: sessionIdFor('fresh-session') });
    if (at.endsWith('/session/person')) return json({ person: { name: 'Mia Hart' } });
    const business = /^\/api\/b\/([a-z]+)\//u.exec(at)?.[1];
    if (business === undefined) return json({ ok: true });
    if (ended) {
      return json({ refused: true, code: 'AUTH_SESSION_EXPIRED', names: [], fixes: [] }, 401);
    }
    if (at.endsWith('/task/read')) {
      return (
        taskReply?.clone() ??
        json({ ok: true, task: task({ key: 'TSK-1', title: TITLES[business] }) })
      );
    }
    if (at.endsWith('/session/capabilities')) {
      return json({ ok: true, personId: 'p', businessKey: business, grants: [] });
    }
    if (at.endsWith('/person/list')) return json({ ok: true, persons: [] });
    if (at.endsWith('/task/queue')) return json({ ok: true, queue: [], alerts: [], outages: [] });
    if (at.endsWith('/task/board')) return json({ ok: true, tasks: [] });
    if (at.endsWith('/inbox/read')) return json({ ok: true, inbox: [] });
    if (at.endsWith('/inbox/count')) return json({ ok: true, owed: 0 });
    return silent();
  };
  const own: typeof globalThis.fetch = (url, init) => {
    const to = String(url);
    const body: unknown = JSON.parse(typeof init?.body === 'string' ? init.body : '{}');
    requests.push({ to, body });
    return Promise.resolve(answer(to));
  };
  // Mia's one business is the one each case signs her in to (`signIn` names it).
  const standIn = signInStandIn(own, { [MIA.email]: MIA.businessKey });
  return {
    fetch: standIn.fetch,
    businessOf: standIn.businessOf,
    requests,
    end: (): void => {
      ended = true;
    },
  };
}
const addressBar = { go: (_path: string): void => undefined };
/** The stand-in the last opened App signs in through. */
let lastServer: { readonly businessOf: Map<string, string> } = { businessOf: new Map() };
/** The application on the tab's real storage, as `main.tsx` composes it. */
export async function open(address: string, seed: Record<string, string> = {}, api = server()) {
  lastServer = api;
  for (const [key, value] of Object.entries(seed)) window.sessionStorage.setItem(key, value);
  const sessions = new SessionStore(window.sessionStorage);
  function Harness(): ReactElement {
    const [path, setPath] = useState(address);
    addressBar.go = setPath;
    return (
      <App
        path={path}
        navigate={setPath}
        sessions={sessions}
        gotrueUrl="http://identity.invalid"
        apiOrigin=""
        fetch={api.fetch}
        storage={window.sessionStorage}
      />
    );
  }
  const view = await mount(<Harness />);
  await settle();
  return { view, api, sessions };
}
export type View = Awaited<ReturnType<typeof open>>['view'];
export const go = async (path: string): Promise<void> => {
  await act(() => {
    addressBar.go(path);
  });
  await settle();
};
/** Every draft key the tab holds. */
export const draftKeys = (): readonly string[] =>
  Array.from({ length: window.sessionStorage.length }, (_, i) => window.sessionStorage.key(i))
    .filter((key): key is string => key?.startsWith(DRAFT_PREFIX) ?? false)
    .toSorted();
/** Open-task pointers are checked separately: removing drafts proves nothing about these. */
export const openKeys = (): readonly string[] =>
  Array.from({ length: window.sessionStorage.length }, (_, i) => window.sessionStorage.key(i))
    .filter((key): key is string => key?.startsWith(OPEN_PREFIX) ?? false)
    .toSorted();
const panelTitle = (view: View): string | null =>
  view.find('[data-task-panel] [data-panel-title]')?.textContent ?? null;
/** On the task page: a draft kept (typed, then closed) and the task panel open over it. */
export async function workInProgress(view: View): Promise<void> {
  await view.click('[data-panel-door="open"]');
  await settle();
  await view.click('[data-panel-head="new"]');
  await view.type('#panel-draft-name', CANARY);
  await view.click(`.dpanel[data-panel-id="task"] [data-act="close"]`);
  await view.click('[data-panel-door="open"]');
  await settle();
  expect(panelTitle(view)).toBe(TITLES['alpha']);
  expect(draftKeys()).toStrictEqual([`${DRAFT_PREFIX}alpha:mia@alpha.local`]);
  expect(openKeys()).toStrictEqual([`${OPEN_PREFIX}alpha:mia@alpha.local`]);
  expect(
    JSON.parse(window.sessionStorage.getItem(`${OPEN_PREFIX}alpha:mia@alpha.local`) ?? 'null'),
  ).toMatchObject({ taskKey: 'TSK-1', door: 'open' });
}
/** Sign in as `email`, whose one business the server names as `business`. */
export async function signIn(
  view: View,
  email: string,
  business = 'alpha',
  api: { readonly businessOf: Map<string, string> } = lastServer,
): Promise<void> {
  api.businessOf.set(email, business);
  await view.type('#signin-email', email);
  await view.type('#signin-password', 'whatever-it-is');
  await view.click('form.signin__form button[type="submit"]');
  await settle();
}
/** Signed out: no draft anywhere in the tab, and no panel. */
export function expectNothingKept(view: View): void {
  expect(view.find('#signin-email')).not.toBeNull();
  expect(draftKeys()).toStrictEqual([]);
  expect(openKeys()).toStrictEqual([]);
  expect(view.find('[data-task-panel]')).toBeNull();
  expect(JSON.stringify({ ...window.sessionStorage })).not.toContain(CANARY);
}
/** Signed in again, on the task page: no panel came back, and New task opens an empty draft. */
export async function expectFreshStart(view: View): Promise<void> {
  await go('/task/TSK-1');
  expect(view.find('[data-task-panel]')).toBeNull();
  expect(view.find('[data-draft-panel]')).toBeNull();
  await view.click('[data-panel-door="open"]');
  await settle();
  await view.click('[data-panel-head="new"]');
  expect(view.host.querySelector<HTMLInputElement>('#panel-draft-name')?.value).toBe('');
  expect(view.text()).not.toContain(CANARY);
}
