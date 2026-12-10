// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment jsdom
//
// #2634 through the whole application: the Agent pane's top-up, refused for a
// money step-up, sends again on the new provider session once the code is
// good: the task page stays drawn through that session change (its open prompt
// keeps it), or the pane would go before it sends. The task is read again
// under the new session, and once that answer lands every frame React commits
// draws the new session's task and none of the earlier one.

import { Profiler, useState, type ReactElement } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { App } from '../../apps/web/src/App.tsx';
import { SessionStore } from '../../apps/web/src/session/token.ts';
import { SESSION_HEADER } from '../../packages/core-wire/src/index.ts';
import { mount, type Mounted } from '../surfaces/mount.tsx';
import { json, settle, storage } from './mp-2-1-support.tsx';

const TASK_ID = '66666666-6666-4666-8666-666666666634';
const RUN_ID = '88888888-8888-4888-8888-888888888834';
const AAL2 = 'tok-aal2-2634';
const EARLIER = 'Task as the earlier session read it';
const LATER = 'Task as the new session read it';
const PROMPT = '[data-step-up="prompt"]';
const STEP_UP = [
  'Sign in again with the code from your authenticator app, then retry.',
  'A money action needs a sign-in with the second factor in the last 60 minutes.',
];

const never = (): Promise<Response> => new Promise<Response>(() => {});
const refusal = (code: string, fixes: readonly string[], status = 403): Response =>
  json({ refused: true, code, names: [], fixes }, status);

/** One approved run stopped at its budget, so the Agent pane draws its top-up. */
function task(title: string) {
  const gate = { id: 'g-34', state: 'approved', round: 0, expiresAt: '2026-10-01T00:00:00.000Z' };
  const version = {
    versionId: 'v-34',
    version: 1,
    purpose: 'send_the_reply',
    maximumMinor: 1_800,
    currency: 'AUD',
    payloadDigest: 'digest-34',
    payload: {},
    supersededAt: null,
    runId: RUN_ID,
    checks: [],
    evidence: null,
    gate: { ...gate, expired: false, payloadDigest: 'digest-34' },
  };
  const lineage = { lineageId: 'l-34', state: 'live', versions: [version] };
  const stop = {
    askId: 'ask-34',
    runId: RUN_ID,
    number: 1,
    kind: 'stop',
    ceilingMinor: 400,
    spentMinor: 390,
    currency: 'AUD',
    raisedAt: '2026-09-30T01:00:00.000Z',
    answer: null,
    awaitingSecond: null,
  };
  return {
    id: TASK_ID,
    key: 'TSK-34',
    title,
    description: null,
    state: { id: 's1', key: 'active', label: 'Active', machineCategory: 'started' },
    assignee: null,
    due: null,
    priority: null,
    completedAt: null,
    revision: 3,
    history: [],
    comments: [],
    proposals: [{ ...lineage, decisions: [], reservations: [] }],
    ledger: { envelopes: [], stops: [stop] },
  };
}

/** The API, signed in as `sid-old`: money asks the step-up; the new session's task read waits for the test. */
function api(resent: string = 'applied') {
  const topUps: (string | null)[] = [];
  const later: { answer: (() => void) | null; asked: number } = { answer: null, asked: 0 };
  const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const headers = new Headers(init?.headers);
    const session = headers.get(SESSION_HEADER);
    const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
    if (url === '/api/session')
      return headers.get('authorization') === `Bearer ${AAL2}`
        ? json({ ok: true, session: 'sid-new' })
        : refusal('AUTH_UNKNOWN_LOGIN', [], 401);
    if (url === '/api/session/end') return json({ ok: true });
    if (url.endsWith('/account/factor/verify'))
      return body['code'] === '123456'
        ? json({ accessToken: AAL2, refreshToken: 'refresh-2634', expiresIn: 3600 })
        : refusal('SECOND_FACTOR_INVALID', ['Check the code.']);
    if (url.endsWith('/run/top_up')) {
      topUps.push(session);
      return session === 'sid-new'
        ? json({ recordId: TASK_ID, revision: null, detail: { state: resent } })
        : refusal('STEP_UP_REQUIRED', STEP_UP);
    }
    if (url.endsWith('/session/capabilities'))
      return json({
        ok: true,
        personId: 'p-mia',
        businessKey: 'alpha',
        grants: [{ collection: 'billing', action: 'decide' }],
      });
    if (url.endsWith('/task/read') && session === 'sid-old')
      return json({ ok: true, task: task(EARLIER) });
    if (url.endsWith('/task/read')) {
      later.asked += 1;
      return await new Promise<Response>((resolve) => {
        later.answer = () => resolve(json({ ok: true, task: task(LATER) }));
      });
    }
    if (url.endsWith('/person/list')) return json({ ok: true, persons: [] });
    if (url.endsWith('/session/person')) return json({ person: { name: 'Mia Hart' } });
    return await never();
  }) as unknown as typeof globalThis.fetch;
  return { fetch, topUps, later };
}

const live: Mounted[] = [];
afterEach(async () => {
  await Promise.all(live.splice(0).map((view) => view.unmount()));
});

/** The task page as Mia in `sid-old`, every frame React commits recorded with its session. */
async function onTheTask(server: ReturnType<typeof api>) {
  const seed = {
    portal: null,
    businessKey: 'alpha',
    email: 'mia@alpha.local',
    sessionId: 'sid-old',
  };
  const sessions = new SessionStore(storage({ 'ops-astro.session': JSON.stringify(seed) }).like);
  const frames: { readonly session: string | undefined; readonly text: string }[] = [];
  let host: HTMLElement | null = null;
  const commit = (): void => {
    frames.push({ session: sessions.session?.sessionId, text: host?.textContent ?? '' });
  };
  function Harness(): ReactElement {
    const [path, setPath] = useState('/task/TSK-34');
    return (
      <Profiler id="app" onRender={commit}>
        <App
          path={path}
          navigate={setPath}
          sessions={sessions}
          gotrueUrl="http://identity.invalid"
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
  await settle();
  return { view, sessions, frames };
}

it('through the step-up, the task page stays drawn, the top-up sends on the new session, and the new task replaces the earlier one', async () => {
  const server = api();
  const { view, sessions, frames } = await onTheTask(server);
  expect(view.text()).toContain(EARLIER);
  await view.type('[data-section="agent"] [data-stop="amount"]', '2.50');
  await view.click('[data-section="agent"] [data-stop="top-up"]');
  await settle();
  await view.type(`${PROMPT} [data-step-up="code"]`, '123456');
  await view.click(`${PROMPT} [data-step-up="confirm"]`);
  await settle();
  expect(sessions.session?.sessionId).toBe('sid-new');
  expect(server.topUps).toStrictEqual(['sid-old', 'sid-new']);

  // The task is read again for the new session.
  expect(server.later.asked).toBeGreaterThan(0);

  const before = frames.length;
  server.later.answer?.();
  await settle();
  const landed = frames.slice(before);
  expect(landed.length).toBeGreaterThan(0);
  expect(landed.at(-1)?.text).toContain(LATER);
  const first = landed.findIndex((frame) => frame.text.includes(LATER));
  expect(landed.slice(first).filter((frame) => frame.text.includes(EARLIER))).toEqual([]);
});

it('the resend’s answer, waiting on a second person, is still said once the new session’s task lands', async () => {
  const server = api('awaiting_second');
  const { view, sessions } = await onTheTask(server);
  await view.type('[data-section="agent"] [data-stop="amount"]', '2.50');
  await view.click('[data-section="agent"] [data-stop="top-up"]');
  await settle();
  await view.type(`${PROMPT} [data-step-up="code"]`, '123456');
  await view.click(`${PROMPT} [data-step-up="confirm"]`);
  await settle();
  expect(sessions.session?.sessionId).toBe('sid-new');
  expect(server.topUps).toStrictEqual(['sid-old', 'sid-new']);
  server.later.answer?.();
  await settle();
  expect(view.text()).toContain(LATER);
  expect(view.host.querySelector('[data-section="agent"]')?.textContent).toContain(
    'applies when a second person approves the same amount',
  );
});
