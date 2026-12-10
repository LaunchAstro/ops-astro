// SPDX-License-Identifier: AGPL-3.0-only
//
// The task page with two proposals, each on its own gate, and a budget stop,
// on a stubbed server that counts every decide, top-up and task read: the
// step-up proofs on a decision the decide controls close mount it.

import { expect } from 'vitest';
import { useState } from 'react';
import { TaskDetailScreen } from '../../apps/web/src/screens/TaskDetail.tsx';
import { OperationsClient } from '../../apps/web/src/operations/client.ts';
import { StepUpContext } from '../../apps/web/src/records/use-money-command.ts';
import { mount, type Mounted } from './mount.tsx';
import { json, refused, taskWith, tick } from './task-page-fixture.tsx';

/** A run stopped at its ceiling, answered from the Agent pane with a top-up. */
const stop = {
  askId: 'ask-1',
  runId: 'run-1',
  number: 1,
  kind: 'stop',
  ceilingMinor: 400,
  spentMinor: 390,
  currency: 'AUD',
  raisedAt: '2026-10-01T00:00:00Z',
  answer: null,
  awaitingSecond: null,
};

/** The fixture's task with a second proposal, on its own gate, and a budget stop; the first gate approved once stored. */
function twoGateTask(approved = false) {
  const task = taskWith({ state: approved ? 'approved' : 'pending', expired: false });
  const [first] = task.proposals;
  if (first === undefined) throw new Error('the fixture task has no proposal');
  const [version] = first.versions;
  if (version === undefined) throw new Error('the fixture proposal has no version');
  const later = {
    ...first,
    lineageId: 'l-2',
    versions: [{ ...version, versionId: 'v-2', gate: { ...version.gate, id: 'g-2' } }],
  };
  // The stop is on the shown attempt's own run (the read lists the newest first).
  const shown = {
    ...first,
    versions: [{ ...version, runId: stop.runId }],
    decisions: approved
      ? [{ decision: 'approve', decidedByPersonId: 'p-1', decidedAt: '2026-10-01T01:00:00Z' }]
      : [],
  };
  return { ...task, proposals: [shown, later], ledger: { envelopes: [], stops: [stop] } };
}

export const STEP_UP = (): Response => refused('STEP_UP_REQUIRED', 403);
export const NOT_GRANTED = (): Response => refused('SCOPE_NOT_GRANTED', 403);
export const done = (): Response => json({ recordId: null, revision: null, detail: {} });

/** Each decide and top-up answered in turn, then accepted; every gate decided, top-up sent and task read is counted. */
export function server(
  decides: readonly (() => Response | Promise<Response>)[],
  topUps: readonly (() => Response | Promise<Response>)[] = [],
) {
  const decided: string[] = [];
  let toppedUp = 0;
  let reads = 0;
  let approved = false;
  const answer = (url: string | URL, init?: RequestInit): Response | Promise<Response> => {
    const at = String(url);
    if (at.endsWith('/person/list')) return json({ ok: true, persons: [] });
    if (at.endsWith('/task/read')) {
      reads += 1;
      return json({ ok: true, task: twoGateTask(approved) });
    }
    if (at.endsWith('/task/decide')) {
      const body = JSON.parse(String(init?.body)) as { readonly gateId?: string };
      decided.push(body.gateId ?? 'no gate');
      return (decides[decided.length - 1] ?? done)();
    }
    if (at.endsWith('/run/top_up')) {
      toppedUp += 1;
      return (topUps[toppedUp - 1] ?? done)();
    }
    return refused('NOT_FOUND', 404);
  };
  const fetch = ((url: string | URL, init?: RequestInit) =>
    Promise.resolve(answer(url, init))) as unknown as typeof globalThis.fetch;
  const signIn = (): OperationsClient =>
    new OperationsClient({ origin: '', businessKey: 'alpha', signedIn: true, fetch });
  return {
    decided,
    toppedUp: () => toppedUp,
    reads: () => reads,
    /** The server stores the first gate's approval: every read after shows it decided. */
    approve: () => {
      approved = true;
    },
    first: signIn(),
    steppedUp: signIn(),
  };
}

/** The task page under a sign-in a good code steps up, on to the stepped-up client once `landing` settles. */
export async function stepUpPage(
  api: ReturnType<typeof server>,
  landing?: Promise<void>,
): Promise<Mounted> {
  function Screen() {
    const [client, setClient] = useState(api.first);
    return (
      <StepUpContext.Provider
        value={async () => {
          await Promise.resolve();
          if (landing === undefined) setClient(api.steppedUp);
          else void landing.then(() => setClient(api.steppedUp));
          return { ok: true, sessionId: 'stepped-up' };
        }}
      >
        <TaskDetailScreen client={client} grantKey="alpha:ada" taskKey="TSK-41" />
      </StepUpContext.Provider>
    );
  }
  const page = await mount(<Screen />);
  await tick();
  await page.click('#perspective-tab-agent');
  return page;
}

/** A decision on the gate the Agent pane does not draw, from the proposals, refused the grant. */
export async function refuseOtherGate(page: Mounted): Promise<void> {
  await page.click('[data-proposals="list"] > :last-child [data-decide="approve"]');
  await tick();
  expect(page.find('[data-agent="gate-actions"] [data-gate="closed"]')).not.toBeNull();
}

/** The Agent pane's own refusal line, or null when it draws none. */
export const paneRefusal = (page: Mounted): string | null =>
  page.find('[data-section="agent"] [data-agent="refusal"]')?.textContent ?? null;

/** A write's answer held until `release` gives it, or `lose` drops it on the way back. */
export function heldAnswer() {
  let release: ((response: Response) => void) | undefined;
  let lose: ((error: Error) => void) | undefined;
  const answer = (): Promise<Response> =>
    new Promise((resolve, reject) => {
      release = resolve;
      lose = reject;
    });
  return {
    answer,
    release: (response: Response) => release?.(response),
    lose: () => lose?.(new TypeError('the connection dropped')),
  };
}
