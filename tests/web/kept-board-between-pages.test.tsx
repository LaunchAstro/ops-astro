// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment jsdom
//
// #2596 through the whole application: Tasks, then another page, then Tasks
// again draws the board at once, with no empty or loading flash, while the
// board is read again behind it. The kept board belongs to the person and the
// grant that read it: signed out and in as someone else, or refused once the
// grant is taken away, nothing of it is drawn again, not for one render.

import { act, useState, type ReactElement } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { App } from '../../apps/web/src/App.tsx';
import { SessionStore } from '../../apps/web/src/session/token.ts';
import { SESSION_PATH } from '../../packages/core-wire/src/index.ts';
import { mount, settle, type Mounted } from '../surfaces/mount.tsx';

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const task = (title: string) => ({
  id: '00000000-0000-4000-8000-000000002596',
  key: 'T-2596',
  title,
  state: { id: 's-1', key: 'active', label: 'Active', machineCategory: 'started' },
  assignee: null,
  due: null,
  priority: null,
  completedAt: null,
  revision: 1,
  rank: { number: null, score: null, calc: 'not ranked' },
  stage: null,
  clientSet: false,
  client: null,
  actualMinutes: 0,
  estimateMinutes: null,
  category: null,
  pageLink: null,
  statePosition: 1,
  waitReason: null,
  awaitingDecision: false,
});

const ADA = 'Ada-only planted board task';
const TODO = 'Ada-only planted to-do';
const CLIENT_A = { clientId: '11111111-1111-4111-8111-111111111111', name: 'Client A' };
const MIA = 'Mia-only planted board task';

interface ServerState {
  person: 'ada' | 'mia';
  board: 'answer' | 'hold' | 'refuse' | 'refuse-slowly';
  held: number;
  /** Board refusals that have answered. */
  refused: number;
  /** Other reads held open, by the end of their path. */
  hold: Set<string>;
}

/** The board as the server answers it: held open, refused (at once or after 35 s), or the person's own. */
async function board(state: ServerState): Promise<Response> {
  if (state.board === 'hold') {
    state.held += 1;
    return await new Promise<Response>(() => {});
  }
  if (state.board === 'refuse-slowly')
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 35_000);
    });
  if (state.board !== 'answer') {
    state.refused += 1;
    return json({ refused: true, code: 'SCOPE_NOT_GRANTED', names: [], fixes: [] }, 403);
  }
  const title = state.person === 'ada' ? ADA : MIA;
  const tasks = [{ ...task(title), clientSet: true, client: CLIENT_A }];
  return json({ ok: true, tasks, changedAt: null, viewer: null });
}

/** The API: whoever signed in last reads their own board; the board can be held or refused. */
function server() {
  const state: ServerState = {
    person: 'ada',
    board: 'answer',
    held: 0,
    refused: 0,
    hold: new Set<string>(),
  };
  const fetch = (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = String(input);
    if (url.startsWith('http://identity.invalid/token')) {
      const body = String(init?.body ?? '');
      return json({ access_token: body.includes('mia') ? 'test-only-mia' : 'test-only-ada' });
    }
    if (url === SESSION_PATH) {
      const bearer = new Headers(init?.headers).get('authorization') ?? '';
      state.person = bearer.includes('mia') ? 'mia' : 'ada';
      return json({ ok: true });
    }
    if (url === `${SESSION_PATH}/end`) return json({ ok: true });
    if ([...state.hold].some((end) => url.endsWith(end)))
      return await new Promise<Response>(() => {});
    if (url.endsWith('/task/todos'))
      return json({
        ok: true,
        todos: [{ ...task(TODO), tags: [], waitingComments: 0, whoseMove: 'Team' }],
      });
    if (url.endsWith('/task/board')) return await board(state);
    if (url.endsWith('/inbox/read')) return json({ ok: true, inbox: [] });
    if (url.endsWith('/inbox/count')) return json({ ok: true, owed: 0 });
    if (url.endsWith('/person/list')) return json({ ok: true, persons: [] });
    if (url.endsWith('/client/list')) return json({ ok: true, clients: [CLIENT_A] });
    if (url.includes('/live')) return new Response(null, { status: 503 });
    return json({ ok: true });
  }) as typeof globalThis.fetch;
  return { state, fetch };
}

const views: Mounted[] = [];
afterEach(async () => {
  await Promise.all(views.splice(0).map((view) => view.unmount()));
});

async function lands(): Promise<void> {
  for (let turn = 0; turn < 6; turn += 1) {
    // eslint-disable-next-line no-await-in-loop -- each answer lands before the next read
    await settle();
  }
}

async function signedInAsAda(start = '/projects/') {
  const api = server();
  const sessions = new SessionStore(null);
  sessions.set({ businessKey: 'alpha', email: 'ada@alpha.local' });
  let go: ((path: string) => void) | null = null;
  function Page(): ReactElement {
    const [path, setPath] = useState(start);
    go = setPath;
    return (
      <App
        path={path}
        navigate={setPath}
        sessions={sessions}
        gotrueUrl="http://identity.invalid"
        apiOrigin=""
        fetch={api.fetch}
        storage={null}
      />
    );
  }
  const view = await mount(<Page />);
  views.push(view);
  /** Move to `path` and draw the render that mounts it, before any read can answer. */
  const move = async (path: string) => {
    await act(() => {
      go?.(path);
    });
  };
  await lands();
  return { api, sessions, view, move };
}

/** Every text the page draws from now on, frame by frame. */
function watch(view: Mounted): () => string {
  const seen: string[] = [view.text()];
  const observer = new MutationObserver(() => {
    seen.push(view.text());
  });
  observer.observe(view.host, { subtree: true, childList: true, characterData: true });
  return () => {
    observer.disconnect();
    return seen.join('\n');
  };
}

/** Sign out from the person menu, then in as Mia, in the same tab. */
async function signOutThenInAsMia(view: Mounted): Promise<void> {
  await view.click('.appbar .who__trigger');
  await view.click('.who__menu button[role="menuitem"]');
  await lands();
  expect(view.find('#signin-email')).not.toBeNull();
  await view.type('#signin-email', 'mia@alpha.local');
  await view.type('#signin-password', 'test-password');
  await view.choose('#signin-business', 'alpha');
  await view.click('form.signin__form button[type="submit"]');
  await lands();
}

it('Tasks, the inbox, then Tasks draws the board at once with no loading flash', async () => {
  const { api, view, move } = await signedInAsAda();
  expect(view.text()).toContain(ADA);

  await move('/inbox/');
  await lands();
  expect(view.text()).not.toContain(ADA);

  api.state.board = 'hold';
  const seen = watch(view);
  await move('/projects/');
  // The board is read again, and has not answered: the kept one is drawn meanwhile.
  expect(api.state.held).toBe(1);
  expect(view.text()).toContain(ADA);
  const drawn = seen();
  expect(drawn).not.toContain('Loading the board');
});

it('signed out and in as someone else, nothing of the first person is drawn', async () => {
  const { api, sessions, view, move } = await signedInAsAda();
  expect(view.text()).toContain(ADA);
  await move('/inbox/');
  await lands();

  const seen = watch(view);
  api.state.board = 'hold';
  await signOutThenInAsMia(view);
  expect(sessions.session?.email).toBe('mia@alpha.local');

  await move('/projects/');
  await lands();
  expect(api.state.held).toBeGreaterThan(0);
  expect(seen()).not.toContain(ADA);
  expect(view.text()).toContain('Loading the board');
});

it('grant taken away: once the board is refused, its kept answer is never drawn again', async () => {
  const { api, view, move } = await signedInAsAda();
  expect(view.text()).toContain(ADA);
  await move('/inbox/');
  await lands();

  api.state.board = 'refuse';
  await move('/projects/');
  await lands();
  expect(view.text()).not.toContain(ADA);

  const seen = watch(view);
  await move('/inbox/');
  await lands();
  api.state.board = 'hold';
  await move('/projects/');
  await lands();
  expect(seen()).not.toContain(ADA);
  expect(view.text()).toContain('Loading the board');
});

it('S2607-2: a client-scoped board come back to draws its kept rows at once', async () => {
  const scoped = `/projects/?board=none&client=${CLIENT_A.clientId}`;
  const { api, view, move } = await signedInAsAda(scoped);
  expect(view.text()).toContain(ADA);
  await move('/inbox/');
  await lands();
  api.state.board = 'hold';
  api.state.hold.add('/client/list');
  await move(scoped);
  expect(api.state.held).toBe(1);
  expect(view.text()).toContain(ADA);
});

it('S2607-3: My to-dos come back to draws its kept list at once', async () => {
  const { api, view, move } = await signedInAsAda('/todos');
  expect(view.text()).toContain(TODO);
  await move('/inbox/');
  await lands();
  api.state.hold.add('/client/list');
  api.state.hold.add('/person/list');
  api.state.hold.add('/task/todos');
  await move('/todos');
  expect(view.text()).toContain(TODO);
});

it('S2607-5: a refusal slower than the live fallback still withdraws the kept board', async () => {
  vi.useFakeTimers({ now: 1_000_000 });
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
  try {
    const { api, view, move } = await signedInAsAda();
    await move('/inbox/');
    await lands();
    // The live channel is out (503), so the board falls back to reading again every 30 s.
    api.state.board = 'refuse-slowly';
    await move('/projects/');
    await lands();
    expect(view.text()).toContain(ADA);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(35_000);
    });
    await lands();
    expect(api.state.refused).toBeGreaterThan(0);
    expect(view.text()).not.toContain(ADA);
  } finally {
    await Promise.all(views.splice(0).map((each) => each.unmount()));
    vi.restoreAllMocks();
    vi.useRealTimers();
  }
});
