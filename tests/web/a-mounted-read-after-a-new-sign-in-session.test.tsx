// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment jsdom
//
// #2630 through the whole application: signing in again with a password (the
// money step-up's sign-in) adopts a new provider session for the same person
// and business. A read that stays mounted through it, here the open
// Notifications panel, is read again for the new session; no frame React
// commits under the new session draws what the earlier session read, not even
// the one render before the read is reset. That holds also for a read whose
// dependencies name no client (Settings), which the new session changes nothing of.

import { Profiler, useState, type ReactElement } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { App } from '../../apps/web/src/App.tsx';
import { SessionStore } from '../../apps/web/src/session/token.ts';
import { SESSION_HEADER } from '../../packages/core-wire/src/index.ts';
import { mount, type Mounted } from '../surfaces/mount.tsx';
import { json, settle, storage } from './mp-2-1-support.tsx';
import { EMAIL, FRESH, GOTRUE, PASSWORD, goodPassword, refusal } from './sign-in-again-support.tsx';

const WRITE = '/budget/set_planning_cap';
const PROMPT = '[data-step-up="prompt"]';
const EARLIER = 'Read-under-the-earlier-session notification';
/** The four-eyes threshold Settings reads under the earlier session alone. */
const THRESHOLD = 987_654_321;
const SIGN_IN = [
  'Sign in again with your password, then retry.',
  'A money action needs a sign-in in the last 60 minutes.',
];

const notification = {
  id: 'n-2630',
  reason: 'assignment',
  workState: 'open',
  access: 'readable',
  owed: true,
  counted: true,
  raisedAt: '2026-12-07T00:00:00Z',
  closedAt: null,
  seenAt: null,
  lastDelivery: null,
  task: { key: 'T-2630', title: EARLIER },
};

/** The API and GoTrue: the inbox and Settings answer `sid-old` alone and hold `sid-new`'s reads; money asks a sign-in. */
function api() {
  const inbox = { held: 0 };
  const settings = { held: 0 };
  const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const headers = new Headers(init?.headers);
    const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
    const session = headers.get(SESSION_HEADER);
    if (url === `${GOTRUE}/token?grant_type=password`) return await goodPassword(body);
    if (url === '/api/session')
      return headers.get('authorization') === `Bearer ${FRESH}`
        ? json({ ok: true, session: 'sid-new' })
        : refusal('AUTH_UNKNOWN_LOGIN', [], 401);
    if (url === '/api/session/end') return json({ ok: true });
    if (url.endsWith(WRITE))
      return session === 'sid-new'
        ? json({ recordId: null, revision: null, detail: { state: 'applied' } })
        : refusal('STEP_UP_REQUIRED', SIGN_IN, 403, ['sign_in']);
    if (url.endsWith('/settings/read') && session === 'sid-old') {
      const planningCap = { limitMinor: 5_000, currency: 'AUD', set: false };
      const fourEyes = {
        key: 'four_eyes_threshold',
        value: THRESHOLD,
        revision: 1,
        updatedAt: null,
      };
      return json({ ok: true, settings: [fourEyes], planningCap });
    }
    if (url.endsWith('/settings/read')) settings.held += 1;
    if (url.endsWith('/session/capabilities')) {
      const grants = [
        { collection: 'billing', action: 'decide' },
        { collection: 'settings', action: 'manage' },
      ];
      return json({ ok: true, personId: 'p-cleo', businessKey: 'alpha', grants });
    }
    if (url.endsWith('/inbox/read') && session === 'sid-old')
      return json({ ok: true, inbox: [notification] });
    if (url.endsWith('/inbox/read')) inbox.held += 1;
    if (url.endsWith('/inbox/count')) return json({ ok: true, owed: 1 });
    return await new Promise<Response>(() => {
      /* never answers */
    });
  }) as unknown as typeof globalThis.fetch;
  return { fetch, inbox, settings };
}

const live: Mounted[] = [];
afterEach(async () => {
  await Promise.all(live.splice(0).map((view) => view.unmount()));
});

async function lands(): Promise<void> {
  for (let turn = 0; turn < 3; turn += 1) {
    // eslint-disable-next-line no-await-in-loop -- each answer lands before the next read
    await settle();
  }
}

/** Settings as Cleo in `sid-old`, every frame React commits recorded with the session it drew under. */
async function signedIn(server: ReturnType<typeof api>) {
  const seed = { portal: null, businessKey: 'alpha', email: EMAIL, sessionId: 'sid-old' };
  const sessions = new SessionStore(storage({ 'ops-astro.session': JSON.stringify(seed) }).like);
  const frames: { readonly session: string | undefined; readonly text: string }[] = [];
  let host: HTMLElement | null = null;
  const commit = (): void => {
    frames.push({ session: sessions.session?.sessionId, text: host?.textContent ?? '' });
  };
  function Harness(): ReactElement {
    const [path, setPath] = useState('/settings');
    return (
      <Profiler id="app" onRender={commit}>
        <App
          path={path}
          navigate={setPath}
          sessions={sessions}
          gotrueUrl={GOTRUE}
          apiOrigin=""
          fetch={server.fetch}
          storage={null}
        />
      </Profiler>
    );
  }
  const view = await mount(<Harness />);
  live.push(view);
  host = view.host;
  await lands();
  return { view, sessions, frames };
}

it('signed in again with a password, the open Notifications panel draws nothing the earlier session read', async () => {
  const server = api();
  const { view, sessions, frames } = await signedIn(server);
  await view.click('[data-panel="notifs"]');
  await lands();
  expect(view.text()).toContain(EARLIER);

  await view.type('#settings-planning-cap', '75');
  await view.click('[data-settings="save-planning-cap"]');
  await lands();
  await view.type(`${PROMPT} [data-step-up="password"]`, PASSWORD);
  await view.click(`${PROMPT} [data-step-up="confirm"]`);
  await lands();
  expect(sessions.session?.sessionId).toBe('sid-new');
  expect(server.inbox.held).toBeGreaterThan(0);

  const after = frames.filter((frame) => frame.session === 'sid-new');
  expect(after.length).toBeGreaterThan(0);
  expect(after.filter((frame) => frame.text.includes(EARLIER))).toEqual([]);
  expect(view.text()).not.toContain(EARLIER);
});

it('signed in again with a password, Settings draws nothing the earlier session read', async () => {
  const server = api();
  const { view, sessions, frames } = await signedIn(server);
  const held = new RegExp(
    `The business holds: .*${THRESHOLD.toLocaleString('en-AU')}|${THRESHOLD}`,
    'u',
  );
  expect(view.text()).toMatch(held);

  await view.type('#settings-planning-cap', '75');
  await view.click('[data-settings="save-planning-cap"]');
  await lands();
  await view.type(`${PROMPT} [data-step-up="password"]`, PASSWORD);
  await view.click(`${PROMPT} [data-step-up="confirm"]`);
  await lands();
  expect(sessions.session?.sessionId).toBe('sid-new');

  const after = frames.filter((frame) => frame.session === 'sid-new');
  expect(after.length).toBeGreaterThan(0);
  expect(after.filter((frame) => held.test(frame.text))).toEqual([]);
  // Read again for the new session, which has not answered.
  expect(server.settings.held).toBeGreaterThan(0);
});
