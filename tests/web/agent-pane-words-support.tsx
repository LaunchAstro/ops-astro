// SPDX-License-Identifier: AGPL-3.0-only
//
// #2636's whole-App harness for the Agent pane's words on the task page: a run
// stopped at its budget with an attempt whose effect is unknown, so the pane
// draws its top-up and write-off. Money writes each wait for the test, and
// every task read after the first waits too (answered, or refused); `raw`
// answers either with no settling, inside one act of the test's own. Every
// frame React commits is recorded.

import { Profiler, useState, type ReactElement } from 'react';
import { expect, vi } from 'vitest';
import { App } from '../../apps/web/src/App.tsx';
import { SessionStore } from '../../apps/web/src/session/token.ts';
import { mount, type Mounted } from '../surfaces/mount.tsx';
import { json, settle, storage } from './mp-2-1-support.tsx';

export const TASK_ID = '666666aa-6666-4666-8666-666666666636';
export const OTHER_ID = '66666666-6666-4666-8666-666666666637';
const RUN_ID = '88888888-8888-4888-8888-888888888836';
const ATTEMPT_ID = '77777777-7777-4777-8777-777777777736';
export const TOP_UP_WAITS = 'applies when a second person approves the same amount';
export const REFUSED = 'Ask a person who decides billing to top up this run.';
export const PANE = '[data-section="agent"]';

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

export type Answer = () => Response;
export const waits =
  (state: string): Answer =>
  () =>
    json({ recordId: TASK_ID, revision: null, detail: { state } });
export const refused: Answer = () =>
  json({ refused: true, code: 'STOP_ALREADY_ANSWERED', names: [], fixes: [REFUSED] }, 409);
export const done: Answer = () =>
  json({ recordId: TASK_ID, revision: null, detail: { state: 'applied' } });

const CAPABILITIES = {
  ok: true,
  personId: 'p-mia',
  businessKey: 'alpha',
  grants: [{ collection: 'billing', action: 'decide' }],
};

/** A task read's answer: the stopped task, another task, or refused. */
const taskRead = (other: boolean, deny: boolean): Response =>
  deny
    ? json({ refused: true, code: 'SCOPE_NOT_GRANTED', names: [], fixes: [] }, 403)
    : json({
        ok: true,
        task: other
          ? task(OTHER_ID, 'TSK-37', 'Another task')
          : task(TASK_ID, 'TSK-36', 'The stopped task'),
      });

/** How a waiting task read is answered: `true` refuses it; `'down'` loses it on the way. */
type Deny = boolean | 'down';
type Held = ((deny: Deny) => void)[];

/** A task read that waits in `held` until the test answers it. */
const waitingRead = (held: Held, other: boolean): Promise<Response> =>
  new Promise<Response>((resolve, reject) => {
    held.push((deny) =>
      deny === 'down' ? reject(new TypeError('Failed to fetch')) : resolve(taskRead(other, deny)),
    );
  });

/** Money writes each wait for the test: answer(i, a). Task reads after the first wait (release). */
export function api() {
  const held: Held = [];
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
      reads += 1;
      if (reads === 1 || other) return taskRead(other, false);
      return await waitingRead(held, other);
    }
    if (url.endsWith('/person/list')) return json({ ok: true, persons: [] });
    if (url.endsWith('/session/person')) return json({ person: { name: 'Mia Hart' } });
    return await never();
  }) as unknown as typeof globalThis.fetch;
  const release = async (deny: Deny = false): Promise<void> => {
    for (const answerRead of held.splice(0)) answerRead(deny);
    await settle();
  };
  const answer = async (i: number, a: Answer): Promise<void> => {
    money[i]?.(a);
    await settle();
  };
  // The same answers with no settling, for a test that answers inside one act of its own.
  const raw = {
    release: (deny: Deny = false): void => {
      for (const answerRead of held.splice(0)) answerRead(deny);
    },
    /** Answer the task read waiting at `i` (in the order they were sent) alone. */
    releaseAt: (i: number, deny: Deny = false): void => {
      held.splice(i, 1)[0]?.(deny);
    },
    answer: (i: number, a: Answer): void => {
      money[i]?.(a);
    },
  };
  return { fetch, release, answer, raw, waiting: () => held.length, writes: () => money.length };
}

const live: Mounted[] = [];
/** Unmounts every page `onTheTask` mounted: each test file calls it after each test. */
export async function unmountAll(): Promise<void> {
  await Promise.all(live.splice(0).map((view) => view.unmount()));
}

/** The task page as Mia, with a way to go to another address. */
export async function onTheTask(server: ReturnType<typeof api>) {
  const seed = {
    portal: null,
    businessKey: 'alpha',
    email: 'mia@alpha.local',
    sessionId: 'sid-36',
  };
  const sessions = new SessionStore(storage({ 'ops-astro.session': JSON.stringify(seed) }).like);
  let go: ((path: string) => void) | null = null;
  // Every frame React commits, as the page's text then.
  const frames: string[] = [];
  let host: HTMLElement | null = null;
  function Harness(): ReactElement {
    const [path, setPath] = useState('/task/TSK-36');
    go = setPath;
    return (
      <Profiler id="app" onRender={() => frames.push(host?.textContent ?? '')}>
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
  host = view.host;
  live.push(view);
  await settle();
  expect(view.text()).toContain('The stopped task');
  return {
    view,
    frames,
    go: async (path: string) => {
      go?.(path);
      await settle();
    },
  };
}

export async function topUp(view: Mounted): Promise<void> {
  await view.type(`${PANE} [data-stop="amount"]`, '2.50');
  await view.click(`${PANE} [data-stop="top-up"]`);
  await settle();
}

export const paneText = (view: Mounted): string => view.host.querySelector(PANE)?.textContent ?? '';
