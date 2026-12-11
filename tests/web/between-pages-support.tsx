// SPDX-License-Identifier: AGPL-3.0-only
//
// The whole application for #2616's between-pages tests: a server whose board
// can be held or refused (at once or after 35 s), Ada signed in, a frame watch,
// and the slow clock for refusals slower than the live channel's fallback.

import { act, Profiler, StrictMode, useState, type ReactElement } from 'react';
import { expect, vi } from 'vitest';
import { App } from '../../apps/web/src/App.tsx';
import { SessionStore } from '../../apps/web/src/session/token.ts';
import { SESSION_PATH } from '../../packages/core-wire/src/index.ts';
import { mount, settle, type Mounted } from '../surfaces/mount.tsx';
import { sessionIdFor, signInStandIn } from './sign-in-stand-in.ts';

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

export const ADA = 'Ada-only planted board task';
export const TODO = 'Ada-only planted to-do';
export const CLIENT_A = { clientId: '11111111-1111-4111-8111-111111111111', name: 'Client A' };
export const MIA = 'Mia-only planted board task';

interface ServerState {
  person: 'ada' | 'mia';
  board: 'answer' | 'hold' | 'refuse' | 'refuse-slowly';
  held: number;
  /** Board refusals that have answered. */
  refused: number;
  /** Other reads held open, by the end of their path. */
  hold: Set<string>;
  /** Every read held open by `hold`, by its path, in the order asked. */
  holding: string[];
  /** The keys `session.capabilities` answers, or null to leave them unknown. */
  grants: readonly Grant[] | null;
}

/** One key the session holds, as `session.capabilities` answers it. */
export interface Grant {
  readonly collection: string;
  readonly action: string;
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
function server(grants: readonly Grant[] | null) {
  const state: ServerState = {
    person: 'ada',
    board: 'answer',
    held: 0,
    refused: 0,
    hold: new Set<string>(),
    holding: [],
    grants,
  };
  const own = (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = String(input);
    if (url.startsWith('http://identity.invalid/token')) {
      const body = String(init?.body ?? '');
      return json({ access_token: body.includes('mia') ? 'test-only-mia' : 'test-only-ada' });
    }
    if (url === SESSION_PATH) {
      const bearer = new Headers(init?.headers).get('authorization') ?? '';
      state.person = bearer.includes('mia') ? 'mia' : 'ada';
      return json({ ok: true, session: sessionIdFor(`${state.person}-session`) });
    }
    if (url === `${SESSION_PATH}/end`) return json({ ok: true });
    if (url.endsWith('/session/capabilities') && state.grants !== null)
      return json({ ok: true, personId: 'p-ada', businessKey: 'alpha', grants: state.grants });
    if ([...state.hold].some((end) => url.endsWith(end))) {
      state.holding.push(url);
      return await new Promise<Response>(() => {});
    }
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
  // Ada and Mia each belong to Alpha alone.
  const { fetch } = signInStandIn(own, { 'ada@alpha.local': 'alpha', 'mia@alpha.local': 'alpha' });
  return { state, fetch };
}

export const views: Mounted[] = [];
/** Frame watches, kept on until the test ends so every later check still sees later frames. */
const observers: MutationObserver[] = [];
/** Each test file's `afterEach`: stop every frame watch and unmount every view. */
export async function cleanUp(): Promise<void> {
  for (const observer of observers.splice(0)) observer.disconnect();
  await Promise.all(views.splice(0).map((view) => view.unmount()));
}

export async function lands(): Promise<void> {
  for (let turn = 0; turn < 6; turn += 1) {
    // eslint-disable-next-line no-await-in-loop -- each answer lands before the next read
    await settle();
  }
}

export async function signedInAsAda(
  start = '/projects/',
  strict = false,
  grants: readonly Grant[] | null = null,
) {
  const api = server(grants);
  const sessions = new SessionStore(null);
  sessions.set({ portal: null, businessKey: 'alpha', email: 'ada@alpha.local' });
  let go: ((path: string) => void) | null = null;
  /** The page's text at every commit React makes, in order: no frame is merged with the next. */
  const commits: string[] = [];
  let drawn: HTMLElement | null = null;
  function Page(): ReactElement {
    const [path, setPath] = useState(start);
    go = setPath;
    return (
      <Profiler id="app" onRender={() => commits.push(drawn?.textContent ?? '')}>
        <App
          path={path}
          navigate={setPath}
          sessions={sessions}
          gotrueUrl="http://identity.invalid"
          apiOrigin=""
          fetch={api.fetch}
          storage={null}
        />
      </Profiler>
    );
  }
  const view = await mount(
    strict ? (
      <StrictMode>
        <Page />
      </StrictMode>
    ) : (
      <Page />
    ),
  );
  views.push(view);
  drawn = view.host;
  /** Move to `path` and draw the render that mounts it, before any read can answer. */
  const move = async (path: string) => {
    await act(() => {
      go?.(path);
    });
  };
  await lands();
  return { api, sessions, view, move, commits };
}

/** Every text the page draws from now on, frame by frame; read it as often as needed. */
export function watch(view: Mounted): () => string {
  const seen: string[] = [view.text()];
  const observer = new MutationObserver(() => {
    seen.push(view.text());
  });
  observer.observe(view.host, { subtree: true, childList: true, characterData: true });
  observers.push(observer);
  return () => {
    // Take what is queued but not yet delivered, so a check never misses the last frame.
    if (observer.takeRecords().length > 0) seen.push(view.text());
    return seen.join('\n');
  };
}

/** Sign out from the person menu, then in as Mia, in the same tab. */
export async function signOutThenInAsMia(view: Mounted): Promise<void> {
  await view.click('.appbar .who__trigger');
  await view.click('.who__menu button[role="menuitem"]');
  await lands();
  expect(view.find('#signin-email')).not.toBeNull();
  await view.type('#signin-email', 'mia@alpha.local');
  await view.type('#signin-password', 'test-password');
  await view.click('form.signin__form button[type="submit"]');
  await lands();
}

/** Fake timers with the tab visible, for refusals slower than the live channel's 30 s fallback. */
export async function withSlowClock(run: () => Promise<void>): Promise<void> {
  vi.useFakeTimers({ now: 1_000_000 });
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
  try {
    await run();
  } finally {
    await Promise.all(views.splice(0).map((each) => each.unmount()));
    vi.restoreAllMocks();
    vi.useRealTimers();
  }
}

export const passes = async (ms: number): Promise<void> => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
  await lands();
};
