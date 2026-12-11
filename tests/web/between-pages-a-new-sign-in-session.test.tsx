// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment jsdom
//
// #2616 through the whole application: signing in again with a password (the
// money step-up's sign-in) adopts a new provider session for the same person
// and business, so the grant key does not move. The answers kept under the
// earlier session go with it: Tasks come back to after the new sign-in draws
// nothing the earlier session read, not for one render.

import { afterEach, expect, it, vi } from 'vitest';
import { SESSION_HEADER } from '../../packages/core-wire/src/index.ts';
import type { Mounted } from '../surfaces/mount.tsx';
import { json, open, settle } from './mp-2-1-support.tsx';
import { EMAIL, FRESH, GOTRUE, PASSWORD, goodPassword, refusal } from './sign-in-again-support.tsx';

const WRITE = '/budget/set_planning_cap';
const PROMPT = '[data-step-up="prompt"]';
const EARLIER = 'Read-under-the-earlier-session board task';
const SIGN_IN = [
  'Sign in again with your password, then retry.',
  'A money action needs a sign-in in the last 60 minutes.',
];

const task = {
  id: '00000000-0000-4000-8000-000000002628',
  key: 'T-2628',
  title: EARLIER,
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
};

/** The API and GoTrue, signed in as `sid-old`: the board answers that session alone; money asks a sign-in. */
function api() {
  const board = { held: 0 };
  const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const headers = new Headers(init?.headers);
    const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
    const session = headers.get(SESSION_HEADER);
    if (url === `${GOTRUE}/token?grant_type=password`) return await goodPassword(body);
    if (url === '/api/session') {
      return headers.get('authorization') === `Bearer ${FRESH}`
        ? json({ ok: true, session: 'sid-new' })
        : refusal('AUTH_UNKNOWN_LOGIN', [], 401);
    }
    if (url === '/api/session/end') return json({ ok: true });
    if (url.endsWith(WRITE)) {
      return session === 'sid-new'
        ? json({ recordId: null, revision: null, detail: { state: 'applied' } })
        : refusal('STEP_UP_REQUIRED', SIGN_IN, 403, ['sign_in']);
    }
    if (url.endsWith('/settings/read')) {
      const planningCap = { limitMinor: 5_000, currency: 'AUD', set: false };
      return json({ ok: true, settings: [], planningCap });
    }
    if (url.endsWith('/session/capabilities')) {
      const grants = [{ collection: 'billing', action: 'decide' }];
      return json({ ok: true, personId: 'p-cleo', businessKey: 'alpha', grants });
    }
    if (url.endsWith('/task/board')) {
      if (session === 'sid-old')
        return json({ ok: true, tasks: [task], changedAt: null, viewer: null });
      board.held += 1;
    }
    if (url.endsWith('/person/list')) return json({ ok: true, persons: [] });
    if (url.endsWith('/client/list')) return json({ ok: true, clients: [] });
    return await new Promise<Response>(() => {
      /* never answers */
    });
  }) as unknown as typeof globalThis.fetch;
  return { fetch, board };
}

const SIGNED_IN = {
  'ops-astro.session': JSON.stringify({
    portal: null,
    businessKey: 'alpha',
    email: EMAIL,
    sessionId: 'sid-old',
  }),
};

const live: Mounted[] = [];
const observers: MutationObserver[] = [];
afterEach(async () => {
  for (const observer of observers.splice(0)) observer.disconnect();
  await Promise.all(live.splice(0).map((view) => view.unmount()));
});

async function lands(): Promise<void> {
  for (let turn = 0; turn < 6; turn += 1) {
    // eslint-disable-next-line no-await-in-loop -- each answer lands before the next read
    await settle();
  }
}

it('signed in again with a password, Tasks come back to draws nothing the earlier session read', async () => {
  const server = api();
  const { view, sessions } = await open('/projects/', { fetch: server.fetch, seed: SIGNED_IN });
  live.push(view);
  await lands();
  expect(view.text()).toContain(EARLIER);

  await view.click('nav a[href="/settings"]');
  await lands();
  await view.type('#settings-planning-cap', '75');
  await view.click('[data-settings="save-planning-cap"]');
  await lands();
  await view.type(`${PROMPT} [data-step-up="password"]`, PASSWORD);
  await view.click(`${PROMPT} [data-step-up="confirm"]`);
  await lands();
  expect(sessions.session?.sessionId).toBe('sid-new');

  const seen: string[] = [view.text()];
  const observer = new MutationObserver(() => {
    seen.push(view.text());
  });
  observer.observe(view.host, { subtree: true, childList: true, characterData: true });
  observers.push(observer);
  await view.click('nav a[href="/tasks/"]');
  await lands();
  if (observer.takeRecords().length > 0) seen.push(view.text());
  expect(server.board.held).toBeGreaterThan(0);
  expect(seen.join('\n')).not.toContain(EARLIER);
  expect(view.text()).toContain('Loading the board');
});
