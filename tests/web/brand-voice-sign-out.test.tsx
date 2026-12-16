// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment jsdom
/* oxlint-disable require-await, max-lines-per-function -- act flushes asynchronous work; the mounted setup follows one session */

import { act, useState } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { App } from '../../apps/web/src/App.tsx';
import { SessionStore } from '../../apps/web/src/session/token.ts';
import { SESSION_HEADER, SESSION_PATH } from '../../packages/core-wire/src/index.ts';
import { AI_PERMISSION_READS } from '../visual/made-up-ai-permission.ts';
import { CLIENT_READS } from '../visual/made-up-client-record.ts';
import { sessionIdFor, signInStandIn } from './sign-in-stand-in.ts';
import { mount, settle } from '../surfaces/mount.tsx';

const CLIENT = CLIENT_READS['questionnaire.get'].questionnaire.clientId;
const SECTION = '[data-voice-section] [data-voice-open] button';
const BOX = '[data-question="q_9b3091711feb"] input';
const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });

async function open() {
  const sessions = new SessionStore(sessionStorage);
  sessions.set({
    portal: null,
    businessKey: 'alpha',
    email: 'first@example.test',
    sessionId: 'old-session',
  });
  const sent: { path: string; session: string | null; localSession: boolean }[] = [];
  let finish: (() => void) | undefined;
  let cookie = 'old-session';
  const own: typeof globalThis.fetch = async (input, init) => {
    const path = String(input);
    if (path.endsWith('/token?grant_type=password'))
      return json({ access_token: 'ops-astro-test-only-new-session' });
    if (path === SESSION_PATH) {
      cookie = sessionIdFor('new-session');
      return json({ ok: true, session: cookie });
    }
    if (path === `${SESSION_PATH}/end` && new Headers(init?.headers).get(SESSION_HEADER) === cookie)
      cookie = '';

    if (path.endsWith('/questionnaire/get')) return json(CLIENT_READS['questionnaire.get']);
    if (path.endsWith('/client/ai_permission'))
      return json(AI_PERMISSION_READS['client.ai_permission']);
    if (path.endsWith('/session/capabilities'))
      return json({ grants: [{ collection: 'questionnaire', action: 'write' }] });
    if (
      path.endsWith('/questionnaire/answer') ||
      path.endsWith('/session/end') ||
      path === `${SESSION_PATH}/end`
    ) {
      sent.push({
        path,
        session: new Headers(init?.headers).get(SESSION_HEADER),
        localSession: sessions.session !== null,
      });
    }
    if (path.endsWith('/questionnaire/answer')) {
      await new Promise<void>((resolve) => {
        finish = resolve;
      });
    }
    return json({ ok: true });
  };
  const { fetch } = signInStandIn(own, { 'second@example.test': 'alpha' });
  function Page() {
    const [path, navigate] = useState(`/portal/${CLIENT}/brand-voice/`);
    return (
      <App
        path={path}
        navigate={navigate}
        sessions={sessions}
        gotrueUrl="http://identity.invalid"
        apiOrigin=""
        fetch={fetch}
        storage={sessionStorage}
        clientAccess={(business, id) => business === 'alpha' && id === CLIENT}
      />
    );
  }
  const page = await mount(<Page />);
  await act(vi.dynamicImportSettled);
  await settle();
  await page.click(SECTION);
  await page.click('.who__trigger');
  return { page, sessions, sent, finish: () => finish?.(), cookie: () => cookie };
}

afterEach(() => {
  vi.useRealTimers();
  sessionStorage.clear();
});

it('sign-out clears the tab immediately, saves the last keystroke, then ends the old session', async () => {
  vi.useFakeTimers();
  const on = await open();
  await on.page.type(BOX, 'Newest answer');
  await on.page.click('.who__menu button[role="menuitem"]');
  expect(on.sessions.session).toBeNull();
  expect(on.page.find('#signin-email')).not.toBeNull();
  expect(on.sent.map((call) => call.path)).toEqual(['/api/b/alpha/questionnaire/answer']);
  expect(on.sent[0]).toMatchObject({ session: 'old-session', localSession: false });
  await act(async () => {
    on.finish();
  });
  expect(on.sent.map((call) => call.path)).toEqual([
    '/api/b/alpha/questionnaire/answer',
    '/api/b/alpha/session/end',
    `${SESSION_PATH}/end`,
  ]);
  expect(on.sent.every((call) => call.session === 'old-session')).toBe(true);
  await on.page.unmount();
});

it('a stalled save delays session.end for at most two seconds', async () => {
  vi.useFakeTimers();
  const on = await open();
  await on.page.type(BOX, 'Newest answer');
  await on.page.click('.who__menu button[role="menuitem"]');
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1999);
  });
  expect(on.sent.map((call) => call.path)).toEqual(['/api/b/alpha/questionnaire/answer']);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1);
  });
  expect(on.sent.map((call) => call.path)).toEqual([
    '/api/b/alpha/questionnaire/answer',
    '/api/b/alpha/session/end',
    `${SESSION_PATH}/end`,
  ]);
  await act(async () => {
    on.finish();
  });
  await on.page.unmount();
});

it('with no pending answer sign-out sends session.end in the same tick', async () => {
  vi.useFakeTimers();
  const on = await open();
  await on.page.click('.who__menu button[role="menuitem"]');
  expect(on.sent.map((call) => call.path)).toEqual([
    '/api/b/alpha/session/end',
    `${SESSION_PATH}/end`,
  ]);
  await on.page.unmount();
});

it('revocation followed by a click before the next render cannot take pending writes', async () => {
  vi.useFakeTimers();
  const on = await open();
  await on.page.type(BOX, 'Unsent answer');
  const button = on.page.find('.who__menu button[role="menuitem"]') as HTMLButtonElement;
  await act(async () => {
    on.sessions.end({
      address: `/portal/${CLIENT}/brand-voice/`,
      businessKey: 'alpha',
      code: 'AUTH_ACCESS_ENDED',
    });
    button.click();
  });
  expect(on.sent.some((call) => call.path.endsWith('/questionnaire/answer'))).toBe(false);
  await on.page.unmount();
});

it('a new login during the drain keeps its own cookie and session after the old save answers', async () => {
  vi.useFakeTimers();
  const on = await open();
  await on.page.type(BOX, 'Old answer');
  await on.page.click('.who__menu button[role="menuitem"]');
  expect(on.sent.map((call) => call.path)).toEqual(['/api/b/alpha/questionnaire/answer']);
  await on.page.type('#signin-email', 'second@example.test');
  await on.page.type('#signin-password', 'password');
  await on.page.click('form.signin__form button[type="submit"]');
  await settle();
  expect(on.sessions.session?.email).toBe('second@example.test');
  expect(on.cookie()).toBe(sessionIdFor('new-session'));
  await act(async () => {
    on.finish();
  });
  expect(on.sessions.session?.email).toBe('second@example.test');
  expect(on.cookie()).toBe(sessionIdFor('new-session'));
  expect(on.sent.every((call) => call.session === 'old-session')).toBe(true);
  await on.page.unmount();
});
