// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
//
// #1465: `budget.top_up` is a money write (`billing:decide`), and a stale
// second factor is refused `STEP_UP_REQUIRED`. The top-up drew that refusal
// and offered no sign-in, so a staff member could not approve it without
// leaving the flow. Like every other money form it now opens the code prompt,
// and a good code sends the same top-up once more through the new sign-in's
// client; a refused code sends nothing.

import { act, type ReactElement } from 'react';
import { expect, it } from 'vitest';
import { TaskDetailScreen } from '../../apps/web/src/screens/TaskDetail.tsx';
import { OperationsClient } from '../../apps/web/src/operations/client.ts';
import { StepUpContext } from '../../apps/web/src/records/use-money-command.ts';
import type { StepUpResult } from '../../apps/web/src/session/step-up.ts';
import { tick } from '../support/react-tick.ts';
import { mount } from './mount.tsx';

const TASK_ID = '44444444-4444-4444-8444-444444444444';

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

/** The task the page reads, with its envelope. */
const taskWith = (envelope: { maximumMinor: number }) => ({
  id: TASK_ID,
  key: 'TSK-41',
  title: 'A task with an approved plan',
  description: null,
  state: { id: 's1', key: 'active', label: 'Active', machineCategory: 'started' },
  assignee: null,
  due: null,
  priority: null,
  completedAt: null,
  revision: 3,
  history: [],
  comments: [],
  proposals: [],
  envelope,
});

/** A task with an envelope; its first `budget.top_up` asks for a fresh sign-in, later ones apply. */
function server() {
  const envelope = {
    id: 'env-1',
    maximumMinor: 250_000,
    heldMinor: 0,
    actualMinor: 180_000,
    currency: 'AUD',
  };
  const task = taskWith(envelope);
  const sent: Record<string, unknown>[] = [];
  const answer = (url: string | URL, init?: RequestInit): Response => {
    const at = String(url);
    const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
    if (at.endsWith('/person/list')) return json({ ok: true, persons: [] });
    if (at.endsWith('/task/read')) return json({ ok: true, task });
    if (at.endsWith('/budget/top_up')) {
      sent.push(body);
      if (sent.length === 1)
        return json(
          {
            refused: true,
            code: 'STEP_UP_REQUIRED',
            names: [],
            fixes: ['A money action needs the second factor in the last 60 minutes.'],
          },
          403,
        );
      envelope.maximumMinor += Number(body['amountMinor']);
      return json({ recordId: TASK_ID, revision: null, detail: { state: 'applied' } });
    }
    return json({ refused: true, code: 'NOT_FOUND', names: [], fixes: [] }, 404);
  };
  const fetch = ((url: string | URL, init?: RequestInit) =>
    Promise.resolve(answer(url, init))) as unknown as typeof globalThis.fetch;
  const client = () =>
    new OperationsClient({ origin: '', businessKey: 'alpha', signedIn: true, fetch });
  return { client, sent };
}

/** The code prompt's answers: a good code signs in again, a wrong one is refused. */
const goodCode = () => Promise.resolve({ ok: true as const, sessionId: 'stepped-up' });
const refusedCode = () =>
  Promise.resolve({ ok: false as const, because: 'That code did not match. Try the next one.' });

function screen(client: OperationsClient, stepUp: () => Promise<StepUpResult>): ReactElement {
  return (
    <StepUpContext.Provider value={stepUp}>
      <TaskDetailScreen client={client} grantKey="alpha:ada" taskKey="TSK-41" />
    </StepUpContext.Provider>
  );
}

it('#1465: the top-up opens the code prompt, and a good code sends the same top-up exactly once more', async () => {
  const api = server();
  const stepUp = goodCode;
  const page = await mount(screen(api.client(), stepUp));
  try {
    await tick();
    await page.type('#top-up-amount', '10');
    await page.click('[data-top-up="submit"]');
    await tick();
    expect(api.sent).toHaveLength(1);
    expect(
      page.find('[data-step-up="prompt"]'),
      'the refusal opens the code prompt',
    ).not.toBeNull();

    await page.type('[data-step-up="code"]', '123456');
    await page.click('[data-step-up="confirm"]');
    await tick();
    // The resend waits for the client the application builds for the new sign-in.
    await act(async () => {
      await page.render(screen(api.client(), stepUp));
    });
    await tick();
    expect(api.sent).toHaveLength(2);
    expect(api.sent[1]).toMatchObject({
      recordId: TASK_ID,
      amountMinor: 1_000,
      fromMaximumMinor: 250_000,
    });
    expect(page.find('[data-step-up="prompt"]')).toBeNull();
    await tick();
    expect(api.sent).toHaveLength(2);
  } finally {
    await page.unmount();
  }
});

it('#1465: a refused code sends nothing more and says why', async () => {
  const api = server();
  const stepUp = refusedCode;
  const page = await mount(screen(api.client(), stepUp));
  try {
    await tick();
    await page.type('#top-up-amount', '10');
    await page.click('[data-top-up="submit"]');
    await tick();
    await page.type('[data-step-up="code"]', '000000');
    await page.click('[data-step-up="confirm"]');
    await tick();
    await act(async () => {
      await page.render(screen(api.client(), stepUp));
    });
    await tick();
    expect(api.sent).toHaveLength(1);
    expect(page.find('[data-step-up="prompt"]')?.textContent).toContain('That code did not match.');
  } finally {
    await page.unmount();
  }
});
