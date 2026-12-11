// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
//
// Session-end proof through the real App and tab storage, with a stand-in API.
// Drafts and open-task pointers belong to one person in one business.
// Alpha and Bravo hold unrelated tasks with the same key, TSK-1.
// R07 also checks the display boundary for a refused client-A task read.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NOT_FOUND, task } from './task-page-stub.tsx';
import { json, unmountAll } from './perspective-support.tsx';
import { settle } from './mp-2-1-support.tsx';
import {
  TITLES,
  MIA,
  DRAFT_PREFIX,
  server,
  open,
  type View,
  go,
  draftKeys,
  openKeys,
  workInProgress,
  signIn,
  expectNothingKept,
  expectFreshStart,
} from './session-end-support.tsx';
afterEach(async () => {
  await unmountAll();
  window.sessionStorage.clear();
  vi.restoreAllMocks();
});
const signedInAsMia = { 'ops-astro.session': JSON.stringify(MIA) };
describe('session end drops the task draft and the open panel', () => {
  it('signing out drops the draft from the tab and closes the panel; signing in again starts fresh', async () => {
    const { view } = await open('/task/TSK-1', signedInAsMia);
    await workInProgress(view);
    await view.click('.appbar .who__trigger');
    await view.click('.who__menu button[role="menuitem"]');
    await settle();
    expectNothingKept(view);
    await signIn(view, MIA.email);
    await expectFreshStart(view);
  });

  it('the session ending drops the draft from the tab and closes the panel', async () => {
    const { view, api } = await open('/task/TSK-1', signedInAsMia);
    await workInProgress(view);
    api.end();
    await go('/projects/');
    expectNothingKept(view);
    await signIn(view, MIA.email);
    await expectFreshStart(view);
  });

  it('person B signing in on the same browser never sees A’s draft or open panel', async () => {
    const { view, api } = await open('/task/TSK-1', signedInAsMia);
    await workInProgress(view);
    api.end();
    await go('/projects/');
    await signIn(view, 'noah@alpha.local');
    expect(draftKeys()).toStrictEqual([]);
    expect(openKeys()).toStrictEqual([]);
    await expectFreshStart(view);
  });
});
describe('a business switch drops the task draft and the open panel', () => {
  it('switching from alpha to bravo closes the panel and never reads bravo’s TSK-1 as alpha’s', async () => {
    const held = {
      'ops-astro.return-to': JSON.stringify({
        address: '/task/TSK-1',
        businessKey: 'bravo',
        code: 'AUTH_SESSION_EXPIRED',
      }),
    };
    const { view, sessions, api } = await open('/sign-in', held);
    await signIn(view, MIA.email, 'alpha');
    await go('/task/TSK-1');
    await workInProgress(view);
    await go('/projects/');
    api.requests.length = 0;
    await view.click('[data-switch="held-address"]');
    await settle();
    expect(sessions.session?.businessKey).toBe('bravo');
    expect(view.text()).toContain(TITLES['bravo']);
    expect(view.find('[data-task-panel]')).toBeNull();
    expect(view.find('[data-draft-panel]')).toBeNull();
    expect(draftKeys()).toStrictEqual([]);
    expect(openKeys()).toStrictEqual([]);
    expect(api.requests.filter(({ to }) => to.endsWith('/task/read'))).toEqual([
      { to: '/api/b/bravo/task/read', body: { recordId: 'TSK-1' } },
    ]);
  });
});
describe('a draft key from another person or business is removed, never read', () => {
  it('on load, another person’s and another business’s draft keys go; this person’s own is kept', async () => {
    const own = JSON.stringify({ title: 'Mia’s own draft' });
    const { view } = await open('/task/TSK-1', {
      ...signedInAsMia,
      [`${DRAFT_PREFIX}alpha:noah@alpha.local`]: JSON.stringify({ title: 'noah-canary' }),
      [`${DRAFT_PREFIX}bravo:mia@alpha.local`]: JSON.stringify({ title: 'bravo-canary' }),
      [`${DRAFT_PREFIX}alpha:mia@alpha.local`]: own,
    });
    expect(draftKeys()).toStrictEqual([`${DRAFT_PREFIX}alpha:mia@alpha.local`]);
    await view.click('[data-panel-door="open"]');
    await settle();
    await view.click('[data-panel-head="new"]');
    expect(view.host.querySelector<HTMLInputElement>('#panel-draft-name')?.value).toBe(
      'Mia’s own draft',
    );
  });
});
const ADA = { portal: null, businessKey: 'alpha', email: 'ada@example.test' };
const ADA_OPEN = 'ops-astro.task-open.alpha:ada@example.test';
const KEY = 'Proj-Verity-Pacing';
const OPEN_CANARY = 'client-A-open-task-canary';
const CANARY_ID = '55555555-5555-4555-8555-555555555555';

describe('R07 own open-task pointer and client read refusal through the App', () => {
  it('Ada’s own saved pointer reloads the planted client-A task', async () => {
    const storage = window.sessionStorage;
    storage.setItem(ADA_OPEN, JSON.stringify({ taskKey: KEY, door: 'open', tab: null }));
    const api = server(
      json({
        ok: true,
        task: task({
          id: CANARY_ID,
          key: KEY,
          title: OPEN_CANARY,
          clientSet: true,
          client: { id: 'client-a', name: 'Client A' },
        }),
      }),
    );
    const { view } = await open('/projects/', { 'ops-astro.session': JSON.stringify(ADA) }, api);
    expect(view.find('[data-task-panel] [data-panel-title]')?.textContent).toBe(OPEN_CANARY);
    expect(view.host.innerHTML).toContain(CANARY_ID);
    expect(api.requests.filter(({ to }) => to.endsWith('/task/read'))).toEqual([
      { to: '/api/b/alpha/task/read', body: { recordId: KEY } },
    ]);
    expect(storage.getItem(ADA_OPEN)).not.toBeNull();
  });

  it('a client-B reader’s own saved pointer cannot display client A after the read is refused', async () => {
    const storage = window.sessionStorage;
    const session = { portal: null, businessKey: 'alpha', email: 'client-b-reader@example.test' };
    const own = `ops-astro.task-open.alpha:${session.email}`;
    storage.setItem(own, JSON.stringify({ taskKey: KEY, door: 'open', tab: null }));
    const reads = vi.spyOn(Storage.prototype, 'getItem');
    const api = server(json(NOT_FOUND, 404));
    const { view } = await open(
      '/projects/',
      { 'ops-astro.session': JSON.stringify(session) },
      api,
    );
    expect(reads.mock.calls.map(([key]) => key)).toContain(own);
    expect(api.requests.filter(({ to }) => to.endsWith('/task/read'))).toEqual([
      { to: '/api/b/alpha/task/read', body: { recordId: KEY } },
    ]);
    expect(view.find('[data-task-panel]')).not.toBeNull();
    expect(view.find('[data-task-panel] [data-refusal="NOT_FOUND"]')).not.toBeNull();
    expect(view.find('[data-task-panel] [data-panel-title]')).toBeNull();
    expect(view.text()).not.toContain(OPEN_CANARY);
    expect(view.text()).not.toContain(KEY);
    expect(view.host.innerHTML).not.toContain(CANARY_ID);
    expect(view.text()).not.toContain('Client A');
  });
});
const LAST_PREFIX = 'ops-astro.task-last.';
/** Last-task pointers, the rail's Task tab memory. */
const lastKeys = (): readonly string[] =>
  Array.from({ length: window.sessionStorage.length }, (_, i) => window.sessionStorage.key(i))
    .filter((key): key is string => key?.startsWith(LAST_PREFIX) ?? false)
    .toSorted();
/** The rail's Task tab, pressed with no task open: the new owner has opened none. */
async function expectNoLastTask(view: View, reads: () => number): Promise<void> {
  const before = reads();
  await view.click('.dock__tab[data-panel="task"]');
  await settle();
  expect(view.find('[data-task-none]')?.textContent).toContain("You haven't opened a task yet.");
  expect(view.find('[data-task-panel]')).toBeNull();
  expect(reads()).toBe(before);
}
describe('the Task tab never reopens the previous owner’s last task', () => {
  it('person B signing in on the same browser finds no last task of A’s', async () => {
    const { view, api } = await open('/task/TSK-1', signedInAsMia);
    await workInProgress(view);
    expect(lastKeys()).toStrictEqual([`${LAST_PREFIX}alpha:mia@alpha.local`]);
    api.end();
    await go('/projects/');
    await signIn(view, 'noah@alpha.local');
    expect(lastKeys()).toStrictEqual([]);
    await expectNoLastTask(
      view,
      () => api.requests.filter(({ to }) => to.endsWith('/task/read')).length,
    );
  });

  it('switching from alpha to bravo keeps no alpha last task and reopens nothing', async () => {
    const held = {
      'ops-astro.return-to': JSON.stringify({
        address: '/task/TSK-1',
        businessKey: 'bravo',
        code: 'AUTH_SESSION_EXPIRED',
      }),
    };
    const { view, sessions, api } = await open('/sign-in', held);
    await signIn(view, MIA.email, 'alpha');
    await go('/task/TSK-1');
    await workInProgress(view);
    await go('/projects/');
    await view.click('[data-switch="held-address"]');
    await settle();
    expect(sessions.session?.businessKey).toBe('bravo');
    expect(lastKeys()).toStrictEqual([]);
    await expectNoLastTask(
      view,
      () => api.requests.filter(({ to }) => to.endsWith('/task/read')).length,
    );
  });
});
