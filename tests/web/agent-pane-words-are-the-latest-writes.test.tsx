// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment jsdom
//
// #2636, found by its race attack: the words the task page holds for the Agent
// pane are the latest write's only. A pane's write still out when the page read
// again (Refresh, or any reread) answers late; by then a new pane may have sent
// a newer write. The late answer must not replace the newer write's words (a
// refusal, or no words for a top-up that went through) with its own. A write
// with nothing newer is still said, whatever reread came between, and a write
// answered after leaving the task draws nothing anywhere, nor one still out
// when the task read was refused.

import { useState, type ReactElement } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { App } from '../../apps/web/src/App.tsx';
import { SessionStore } from '../../apps/web/src/session/token.ts';
import { mount, type Mounted } from '../surfaces/mount.tsx';
import { json, settle, storage } from './mp-2-1-support.tsx';

const TASK_ID = '66666666-6666-4666-8666-666666666636';
const OTHER_ID = '66666666-6666-4666-8666-666666666637';
const RUN_ID = '88888888-8888-4888-8888-888888888836';
const ATTEMPT_ID = '77777777-7777-4777-8777-777777777736';
const TOP_UP_WAITS = 'applies when a second person approves the same amount';
const REFUSED = 'Ask a person who decides billing to top up this run.';
const PANE = '[data-section="agent"]';

const never = (): Promise<Response> => new Promise<Response>(() => {});

const GATE = { id: 'g-36', state: 'approved', round: 0, expiresAt: '2026-10-01T00:00:00.000Z' };
const VERSION = {
  versionId: 'v-36',
  version: 1,
  purpose: 'send_the_reply',
  maximumMinor: 1_800,
  currency: 'AUD',
  payloadDigest: 'digest-36',
  payload: {},
  supersededAt: null,
  runId: RUN_ID,
  checks: [],
  evidence: null,
  gate: { ...GATE, expired: false, payloadDigest: 'digest-36' },
};
/** A held reservation whose attempt's effect is unknown, so the pane draws its write-off. */
const RESERVATION = {
  id: 'res-36',
  envelopeId: 'env-36',
  runId: RUN_ID,
  state: 'held',
  heldMinor: 1_800,
  actualMinor: null,
  classifiedCause: null,
  lease: { state: 'expired' },
  attempt: { id: ATTEMPT_ID, state: 'liability_unknown' },
};
/** The run stopped at its budget, so the pane draws its top-up. */
const STOP = {
  askId: 'ask-36',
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

/** An approved run stopped at its budget, with an attempt whose effect is unknown. */
const task = (id: string, key: string, title: string) => ({
  id,
  key,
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
  proposals: [
    {
      lineageId: 'l-36',
      state: 'live',
      versions: [VERSION],
      decisions: [],
      reservations: [RESERVATION],
    },
  ],
  ledger: { envelopes: [], stops: [STOP] },
});

type Answer = () => Response;
const waits =
  (state: string): Answer =>
  () =>
    json({ recordId: TASK_ID, revision: null, detail: { state } });
const refused: Answer = () =>
  json({ refused: true, code: 'STOP_ALREADY_ANSWERED', names: [], fixes: [REFUSED] }, 409);
const done: Answer = () =>
  json({ recordId: TASK_ID, revision: null, detail: { state: 'applied' } });

const CAPABILITIES = {
  ok: true,
  personId: 'p-mia',
  businessKey: 'alpha',
  grants: [{ collection: 'billing', action: 'decide' }],
};

/** Money writes each wait for the test: answer(i, a). Task reads after the first wait (release). */
function api() {
  const held: ((deny: boolean) => void)[] = [];
  const money: ((a: Answer) => void)[] = [];
  let reads = 0;
  const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
    if (url === '/api/session') return json({ ok: true, session: 'sid-36' });
    if (url.endsWith('/run/top_up') || url.endsWith('/budget/write_off'))
      return await new Promise<Response>((resolve) => {
        money.push((a) => resolve(a()));
      });
    if (url.endsWith('/session/capabilities')) return json(CAPABILITIES);
    if (url.endsWith('/task/read')) {
      const other = body['recordId'] === 'TSK-37' || body['recordId'] === OTHER_ID;
      const read = () =>
        json({
          ok: true,
          task: other
            ? task(OTHER_ID, 'TSK-37', 'Another task')
            : task(TASK_ID, 'TSK-36', 'The stopped task'),
        });
      reads += 1;
      if (reads === 1 || other) return read();
      return await new Promise<Response>((resolve) => {
        held.push((deny) =>
          resolve(
            deny
              ? json({ refused: true, code: 'SCOPE_NOT_GRANTED', names: [], fixes: [] }, 403)
              : read(),
          ),
        );
      });
    }
    if (url.endsWith('/person/list')) return json({ ok: true, persons: [] });
    if (url.endsWith('/session/person')) return json({ person: { name: 'Mia Hart' } });
    return await never();
  }) as unknown as typeof globalThis.fetch;
  const release = async (deny = false): Promise<void> => {
    for (const answerRead of held.splice(0)) answerRead(deny);
    await settle();
  };
  const answer = async (i: number, a: Answer): Promise<void> => {
    money[i]?.(a);
    await settle();
  };
  return { fetch, release, answer, waiting: () => held.length, writes: () => money.length };
}

const live: Mounted[] = [];
afterEach(async () => {
  await Promise.all(live.splice(0).map((view) => view.unmount()));
});

/** The task page as Mia, with a way to go to another address. */
async function onTheTask(server: ReturnType<typeof api>) {
  const seed = { businessKey: 'alpha', email: 'mia@alpha.local', sessionId: 'sid-36' };
  const sessions = new SessionStore(storage({ 'ops-astro.session': JSON.stringify(seed) }).like);
  let go: ((path: string) => void) | null = null;
  function Harness(): ReactElement {
    const [path, setPath] = useState('/task/TSK-36');
    go = setPath;
    return (
      <App
        path={path}
        navigate={setPath}
        sessions={sessions}
        gotrueUrl="http://identity.invalid"
        apiOrigin=""
        fetch={server.fetch}
        storage={null}
      />
    );
  }
  const view = await mount(<Harness />);
  live.push(view);
  await settle();
  expect(view.text()).toContain('The stopped task');
  return {
    view,
    go: async (path: string) => {
      go?.(path);
      await settle();
    },
  };
}

async function topUp(view: Mounted): Promise<void> {
  await view.type(`${PANE} [data-stop="amount"]`, '2.50');
  await view.click(`${PANE} [data-stop="top-up"]`);
  await settle();
}

const paneText = (view: Mounted): string => view.host.querySelector(PANE)?.textContent ?? '';

it('a slow first top-up answering after a second, refused one, leaves the refusal said', async () => {
  const server = api();
  const { view } = await onTheTask(server);
  // The first top-up, still out when the page reads again.
  await topUp(view);
  expect(server.writes()).toBe(1);
  await view.click('[data-refresh="task"]');
  await server.release();
  expect(view.host.querySelector(PANE)).not.toBeNull();
  // A second top-up, from the pane the reread drew.
  await topUp(view);
  expect(server.writes()).toBe(2);
  await server.answer(1, refused);
  await server.release();
  expect(paneText(view)).toContain(REFUSED);
  // The slow first answer lands last.
  await server.answer(0, done);
  await server.release();
  expect(view.text()).toContain('The stopped task');
  expect(paneText(view)).toContain(REFUSED);
});

it('a slow first top-up waiting on a second person, answering after a second top-up that applied, draws no wait', async () => {
  const server = api();
  const { view } = await onTheTask(server);
  await topUp(view);
  await view.click('[data-refresh="task"]');
  await server.release();
  await topUp(view);
  await server.answer(1, done);
  await server.release();
  expect(paneText(view)).not.toContain(TOP_UP_WAITS);
  await server.answer(0, waits('awaiting_second'));
  await server.release();
  expect(view.text()).toContain('The stopped task');
  expect(paneText(view)).not.toContain(TOP_UP_WAITS);
});

it('a top-up answered after the person went to another task and back draws nothing', async () => {
  const server = api();
  const { view, go } = await onTheTask(server);
  await topUp(view);
  await go('/task/TSK-37');
  expect(view.text()).toContain('Another task');
  await go('/task/TSK-36');
  await server.release();
  expect(view.text()).toContain('The stopped task');
  await server.answer(0, waits('awaiting_second'));
  await server.release();
  expect(view.text()).not.toContain(TOP_UP_WAITS);
});

it('a top-up answered while on another task draws nothing there nor back', async () => {
  const server = api();
  const { view, go } = await onTheTask(server);
  await topUp(view);
  await go('/task/TSK-37');
  await server.answer(0, waits('awaiting_second'));
  expect(view.text()).not.toContain(TOP_UP_WAITS);
  await go('/task/TSK-36');
  await server.release();
  expect(view.text()).toContain('The stopped task');
  expect(view.text()).not.toContain(TOP_UP_WAITS);
});

it('a write answered while the page was rereading from Refresh is still said', async () => {
  const server = api();
  const { view } = await onTheTask(server);
  await topUp(view);
  await view.click('[data-refresh="task"]');
  await server.answer(0, waits('awaiting_second'));
  await server.release();
  await server.release();
  expect(view.text()).toContain('The stopped task');
  expect(paneText(view)).toContain(TOP_UP_WAITS);
});

it('a write still out when the task read is refused draws nothing once it answers and the task is read again', async () => {
  const server = api();
  const { view } = await onTheTask(server);
  await topUp(view);
  await view.click('[data-refresh="task"]');
  await server.release(true);
  expect(view.host.querySelector(PANE)).toBeNull();
  // The top-up answers after the refusal; the reread it starts is answered.
  await server.answer(0, waits('awaiting_second'));
  await server.release();
  expect(view.text()).toContain('The stopped task');
  expect(paneText(view)).not.toContain(TOP_UP_WAITS);
});
