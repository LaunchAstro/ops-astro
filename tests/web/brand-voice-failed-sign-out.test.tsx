// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment jsdom
/* oxlint-disable require-await, max-lines-per-function -- act flushes async work; mounted cases follow sign-out and sign-in */

import { act, useState } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { App } from '../../apps/web/src/App.tsx';
import { SessionStore, voiceDraftKey } from '../../apps/web/src/session/token.ts';
import { draftStore } from '../../apps/web/src/screens/brand-voice/drafts.ts';
import { PENDING_WRITE_WAIT_MS, SESSION_END_WAIT_MS } from '../../apps/web/src/sign-out.ts';
import { SESSION_HEADER, SESSION_PATH } from '../../packages/core-wire/src/index.ts';
import { AI_PERMISSION_READS } from '../visual/made-up-ai-permission.ts';
import { CLIENT_READS } from '../visual/made-up-client-record.ts';
import { mount, settle } from '../surfaces/mount.tsx';
import { sessionIdFor, signInStandIn } from './sign-in-stand-in.ts';

const CLIENT = CLIENT_READS['questionnaire.get'].questionnaire.clientId;
const ADDRESS = `/portal/${CLIENT}/brand-voice/`;
const SECTION = '[data-voice-section] [data-voice-open] button';
const BOX = '[data-question="q_9b3091711feb"] input';
const json = (body: unknown) => Response.json(body);
type StorageKind = 'working' | 'absent' | 'blocked';
type Reply = 'success' | 'failure' | 'refusal';

async function open(kind: StorageKind = 'working', stalledEnd = false) {
  vi.useFakeTimers();
  const storage = kind === 'absent' ? null : sessionStorage;
  const sessions = new SessionStore(storage);
  sessions.set({
    portal: { client: { id: CLIENT, name: 'Example client' } },
    businessKey: 'alpha',
    email: 'first@example.test',
    sessionId: 'old-session',
  });
  if (kind === 'blocked')
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('Blocked');
    });
  const sent: { path: string; session: string | null; value?: unknown }[] = [];
  let retry = false;
  let finish!: (reply: Reply) => void;
  let cookie = 'old-session';
  const own: typeof globalThis.fetch = async (input, init) => {
    const path = String(input);
    if (path.endsWith('/token?grant_type=password'))
      return json({ access_token: 'ops-astro-test-only-new-session' });
    if (path === SESSION_PATH) {
      cookie = sessionIdFor('new-session');
      return json({ ok: true, session: cookie });
    }
    if (path.endsWith('/questionnaire/get')) return json(CLIENT_READS['questionnaire.get']);
    if (path.endsWith('/client/ai_permission'))
      return json(AI_PERMISSION_READS['client.ai_permission']);
    if (path.endsWith('/session/capabilities'))
      return json({ grants: [{ collection: 'questionnaire', action: 'write' }] });
    const session = new Headers(init?.headers).get(SESSION_HEADER);
    if (path.endsWith('/questionnaire/answer')) {
      const body = JSON.parse(String(init?.body)) as { value: unknown };
      sent.push({ path, session, value: body.value });
      if (!retry) throw new Error('Offline');
      const reply = await new Promise<Reply>((resolve) => {
        finish = resolve;
      });
      if (reply === 'failure') throw new Error('Still offline');
      if (reply === 'refusal')
        return new Response(
          JSON.stringify({ refused: true, code: 'AUTH_SESSION_EXPIRED', names: [], fixes: [] }),
          { status: 401 },
        );
      return json({ ok: true });
    }
    if (path.endsWith('/session/end') || path === `${SESSION_PATH}/end`) {
      sent.push({ path, session });
      if (path.endsWith('/api/b/alpha/session/end') && stalledEnd) await new Promise(() => {});
      if (path === `${SESSION_PATH}/end` && session === cookie) cookie = '';
    }
    return json({ ok: true });
  };
  const { fetch } = signInStandIn(own, { 'second@example.test': 'alpha' });
  let go!: (path: string) => void;
  function Page() {
    const [path, navigate] = useState(ADDRESS);
    go = navigate;
    return (
      <App
        path={path}
        navigate={navigate}
        sessions={sessions}
        gotrueUrl="http://identity.invalid"
        apiOrigin=""
        fetch={fetch}
        storage={storage}
        clientAccess={(business, id) => business === 'alpha' && id === CLIENT}
      />
    );
  }
  const page = await mount(<Page />);
  await act(vi.dynamicImportSettled);
  await settle();
  await page.click(SECTION);
  return {
    page,
    sessions,
    sent,
    cookie: () => cookie,
    finish: async (reply: Reply) => await act(async () => finish(reply)),
    go: async () => await act(async () => go(ADDRESS)),
    failedEdit: async (answer: string) => {
      await page.type(BOX, answer);
      await act(async () => await vi.advanceTimersByTimeAsync(650));
      expect(page.text()).toContain('Not saved.');
    },
    signOut: async () => {
      retry = true;
      await page.click('.clientframe__out');
      expect(sessions.session).toBeNull();
      expect(page.find('#signin-email')).not.toBeNull();
      expect(sessionStorage.getItem(voiceDraftKey('alpha'))).toBeNull();
    },
  };
}

const paths = (sent: readonly { path: string }[]) => sent.map((call) => call.path);
const ANSWER = '/api/b/alpha/questionnaire/answer';
const END = '/api/b/alpha/session/end';

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  sessionStorage.clear();
});

it.each(['working', 'absent', 'blocked'] as const)(
  'sign-out retries the newest failed answer once with %s tab storage and the old credentials',
  async (kind) => {
    const on = await open(kind);
    await on.failedEdit('Older answer');
    await on.failedEdit('Newest answer');
    await on.signOut();
    expect(paths(on.sent)).toEqual([ANSWER, ANSWER, ANSWER]);
    expect(on.sent[2]).toMatchObject({
      session: 'old-session',
      value: { main: 'Newest answer', followup: '', note: '' },
    });
    await on.finish('success');
    expect(paths(on.sent)).toEqual([ANSWER, ANSWER, ANSWER, END, `${SESSION_PATH}/end`]);
    expect(on.sent.every((call) => call.session === 'old-session')).toBe(true);
    await on.page.unmount();
  },
);

it('an edit after a failed save is sent once at sign-out before its debounce expires', async () => {
  const on = await open();
  await on.failedEdit('Failed answer');
  await on.page.type(BOX, 'Newer unsent edit');
  await on.signOut();
  expect(paths(on.sent)).toEqual([ANSWER, ANSWER]);
  expect(on.sent[1]?.value).toMatchObject({ main: 'Newer unsent edit' });
  await on.finish('success');
  await act(async () => await vi.advanceTimersByTimeAsync(650));
  expect(paths(on.sent)).toEqual([ANSWER, ANSWER, END, `${SESSION_PATH}/end`]);
  await on.page.unmount();
});

it('a stalled failed-answer retry and session.end keep their separate two-second bounds', async () => {
  const on = await open('working', true);
  await on.failedEdit('Held answer');
  await on.signOut();
  expect(paths(on.sent)).toEqual([ANSWER, ANSWER]);
  await act(async () => await vi.advanceTimersByTimeAsync(PENDING_WRITE_WAIT_MS - 1));
  expect(paths(on.sent)).toEqual([ANSWER, ANSWER]);
  await act(async () => await vi.advanceTimersByTimeAsync(1));
  expect(paths(on.sent)).toEqual([ANSWER, ANSWER, END]);
  await act(async () => await vi.advanceTimersByTimeAsync(SESSION_END_WAIT_MS - 1));
  expect(paths(on.sent)).toEqual([ANSWER, ANSWER, END]);
  await act(async () => await vi.advanceTimersByTimeAsync(1));
  expect(paths(on.sent)).toEqual([ANSWER, ANSWER, END, `${SESSION_PATH}/end`]);
  await on.finish('failure');
  expect(paths(on.sent)).toEqual([ANSWER, ANSWER, END, `${SESSION_PATH}/end`]);
  await on.page.unmount();
});

it.each(['success', 'failure', 'refusal'] as const)(
  'a new login during the failed-answer drain receives no old draft or message after %s',
  async (reply) => {
    const on = await open();
    await on.failedEdit('Private old answer');
    await on.signOut();
    expect(paths(on.sent)).toEqual([ANSWER, ANSWER]);
    await on.page.type('#signin-email', 'second@example.test');
    await on.page.type('#signin-password', 'password');
    await on.page.click('form.signin__form button[type="submit"]');
    await settle();
    expect(on.sessions.session?.email).toBe('second@example.test');
    await on.go();
    await on.page.click(SECTION);
    expect((on.page.find(BOX) as HTMLInputElement).value).toBe(
      CLIENT_READS['questionnaire.get'].questionnaire.answers['q_9b3091711feb']?.main,
    );
    expect(on.page.text()).not.toContain('Not saved.');
    await on.page.type(BOX, 'New login draft');
    await on.finish(reply);
    expect(on.sessions.session?.email).toBe('second@example.test');
    expect(on.cookie()).toBe(sessionIdFor('new-session'));
    expect((on.page.find(BOX) as HTMLInputElement).value).toBe('New login draft');
    expect(draftStore(sessionStorage, 'alpha').of(CLIENT)['q_9b3091711feb']).toMatchObject({
      main: 'New login draft',
    });
    expect(on.page.text()).not.toContain('Not saved.');
    expect(paths(on.sent)).toEqual([ANSWER, ANSWER, END, `${SESSION_PATH}/end`]);
    expect(on.sent.every((call) => call.session === 'old-session')).toBe(true);
    await on.page.unmount();
  },
);
