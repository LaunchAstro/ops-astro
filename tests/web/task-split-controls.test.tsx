// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
//
// #3781: the split task page, which production shows, has the old page's four
// controls: the answer to a request to delete the task, Restart, Propose and
// the budget top-up. Each sends the old page's command and quotes its refusal,
// and is drawn only for a person whose `session.capabilities` hold what the
// server asks for it. The dock's cases: task-panel-delete-request.test.tsx.

import { afterEach, describe, expect, it, vi } from 'vitest';
import { StepUpContext } from '../../apps/web/src/records/use-money-command.ts';
import { TaskDetailScreen } from '../../apps/web/src/screens/TaskDetail.tsx';
import { REQUEST } from './delete-request-support.tsx';
import { json, mount, unmountAll } from './perspective-support.tsx';
import { TASK_ID, task, tick } from './task-page-stub.tsx';
import { bodyOf, page, serving } from './task-split-support.tsx';

afterEach(async () => {
  await unmountAll();
  document.body.replaceChildren();
  vi.unstubAllEnvs();
});

const LINEAGE = '44444444-4444-4444-8444-444444444444';
const ENVELOPE = {
  id: 'env-1',
  capId: 'cap-1',
  currency: 'AUD',
  maximumMinor: 250_000,
  heldMinor: 0,
  actualMinor: 180_000,
};
const MONEY = { envelope: ENVELOPE, capCurrency: 'AUD' };

/** The task's one run, stopped short of a finish. */
const STOPPED = {
  ok: true,
  execution: {
    taskId: TASK_ID,
    outcome: 'ready',
    sourceRevision: 3,
    complete: true,
    next: null,
    events: [],
    runs: [
      {
        runId: '55555555-5555-4555-8555-555555555555',
        lineageId: LINEAGE,
        versionId: '66666666-6666-4666-8666-666666666666',
        state: 'claimed',
        taskRevisionAtRequest: 1,
        createdAt: '2026-11-14T10:00:00Z',
        runOutcome: {
          attemptId: '77777777-7777-4777-8777-777777777777',
          outcome: 'cancelled',
          endCode: 'TASK_CANCELLED',
        },
      },
    ],
  },
};

const refusing = (fix: string) => () =>
  json({ refused: true, code: 'SCOPE_NOT_GRANTED', names: [], fixes: [fix] }, 403);

const passed = () => Promise.resolve({ ok: true as const, sessionId: 'stepped-up' });

describe('a request to delete the task, on the split page', () => {
  const ASKED = { deleteRequest: REQUEST };

  it('a person who may decide confirms it, and can take the task back out of the bin', async () => {
    const { view, sent } = await page(ASKED, { grants: ['task:decide'] });
    expect(view.text()).toContain('Hermes asks to delete this task');
    await view.click('[data-act="confirm-delete"] button');
    await tick();
    expect(bodyOf(sent, 'task/confirm_delete')).toMatchObject([
      { recordId: TASK_ID, requestId: REQUEST.id, expectedRevision: 4 },
    ]);
    expect(view.text()).toContain('1 task moved to the bin.');
    expect(view.find('[data-delete-request]')).toBeNull();
    await view.click('[data-task-undo]');
    expect(bodyOf(sent, 'task/restore')).toMatchObject([{ batchId: 'batch-one' }]);
  });

  it('a person who may decide keeps the task', async () => {
    const { view, sent } = await page(ASKED, { grants: ['task:decide'] });
    await view.click('[data-act="keep"] button');
    await tick();
    expect(bodyOf(sent, 'task/decline_delete')).toMatchObject([
      { recordId: TASK_ID, requestId: REQUEST.id },
    ]);
    expect(view.text()).not.toContain('moved to the bin');
  });

  it('a person who may not decide reads the request and is offered no answer', async () => {
    const { view } = await page(ASKED, { grants: ['task:read', 'task:write'] });
    expect(view.text()).toContain('It was a test task.');
    expect(view.find('[data-delete-request-waits]')).not.toBeNull();
    expect(view.find('[data-act="confirm-delete"]')).toBeNull();
    expect(view.find('[data-act="keep"]')).toBeNull();
  });

  it('a refused answer is quoted and the request stays', async () => {
    const { view } = await page(ASKED, {
      grants: ['task:decide'],
      answers: { 'task/confirm_delete': refusing('Ask for decide on this task.') },
    });
    await view.click('[data-act="confirm-delete"] button');
    await tick();
    expect(view.find('[data-delete-request-refused]')?.textContent).toContain(
      'Ask for decide on this task.',
    );
    expect(view.find('[data-delete-request]')).not.toBeNull();
  });
});

describe('Restart, on the split page', () => {
  it('a person who may decide and write restarts the stopped run', async () => {
    const { view, sent } = await page(
      {},
      { grants: ['task:decide', 'task:write'], execution: STOPPED },
    );
    await view.click('[data-run-restart]');
    await tick();
    expect(bodyOf(sent, 'task/restart')).toMatchObject([{ recordId: TASK_ID, lineageId: LINEAGE }]);
  });

  it.each([['task:write'], ['task:decide']])(
    'a person holding only %s reads that it stopped and is offered no Restart',
    async (grant) => {
      const { view } = await page({}, { grants: [grant], execution: STOPPED });
      expect(view.find('[data-run="finished"]')).not.toBeNull();
      expect(view.find('[data-run-restart]')).toBeNull();
    },
  );

  it('a refused restart is quoted', async () => {
    const { view } = await page(
      {},
      {
        grants: ['task:decide', 'task:write'],
        execution: STOPPED,
        answers: { 'task/restart': refusing('Ask for decide on this task.') },
      },
    );
    await view.click('[data-run-restart]');
    await tick();
    expect(view.find('[data-run-restart-refusal]')?.textContent).toContain(
      'Ask for decide on this task.',
    );
  });
});

describe('Propose and Top up, on the split page', () => {
  it('a person who may write proposes, and is offered no top-up without budget permission', async () => {
    const { view, sent } = await page(MONEY, { grants: ['task:write'] });
    expect(view.find('[data-tp-pane="agent"] #task-propose')).not.toBeNull();
    expect(view.find('[data-top-up]')).toBeNull();
    await view.type('#propose-purpose', 'client_renewal_quote');
    await view.type('#propose-maximum', '12.50');
    await view.click('[data-propose="submit"]');
    await tick();
    expect(bodyOf(sent, 'task/propose')).toMatchObject([
      {
        recordId: TASK_ID,
        purpose: 'client_renewal_quote',
        maximumMinor: 1250,
        currency: 'AUD',
        expectedRevision: 4,
      },
    ]);
  });

  it('a person with budget permission tops up the figure shown, and is offered no proposal without write', async () => {
    const { view, sent } = await page(MONEY, { grants: ['task:read', 'billing:decide'] });
    expect(view.find('[data-top-up="envelope"]')?.textContent).toContain('2,500.00');
    expect(view.find('#task-propose')).toBeNull();
    await view.type('#top-up-amount', '10');
    await view.click('[data-top-up="submit"]');
    await tick();
    expect(bodyOf(sent, 'budget/top_up')).toMatchObject([
      { recordId: TASK_ID, amountMinor: 1_000, fromMaximumMinor: 250_000 },
    ]);
  });
});

it('a refused proposal and a refused top-up are each quoted', async () => {
  const { view } = await page(MONEY, {
    grants: ['task:write', 'billing:decide'],
    answers: {
      'task/propose': refusing('Ask for write on this task.'),
      'budget/top_up': refusing('Ask a holder of budget permission.'),
    },
  });
  await view.type('#top-up-amount', '10');
  await view.click('[data-top-up="submit"]');
  await tick();
  expect(view.find('[data-top-up="refusal"]')?.textContent).toContain(
    'Ask a holder of budget permission.',
  );
  await view.type('#propose-purpose', 'client_renewal_quote');
  await view.type('#propose-maximum', '12.50');
  await view.click('[data-propose="submit"]');
  await tick();
  expect(view.find('[data-propose="refusal"]')?.textContent).toContain(
    'Ask for write on this task.',
  );
});

it('a top-up refused for a fresh sign-in is sent once more through the new sign-in’s client', async () => {
  vi.stubEnv('VITE_OPS_TASK_SPLIT', 'true');
  let refusals = 1;
  const stepUp = {
    refused: true,
    code: 'STEP_UP_REQUIRED',
    names: [],
    fixes: ['A money action needs the second factor in the last 60 minutes.'],
  };
  const options = {
    grants: ['billing:decide'],
    answers: {
      'budget/top_up': () =>
        refusals-- > 0
          ? json(stepUp, 403)
          : json({ recordId: TASK_ID, revision: null, detail: { state: 'applied' } }),
    },
  };
  const before = serving(MONEY, options);
  const after = serving(MONEY, options);
  const screen = (client: typeof before.client) => (
    <StepUpContext.Provider value={passed}>
      <TaskDetailScreen client={client} grantKey="alpha:member" taskKey={task().key} />
    </StepUpContext.Provider>
  );
  const view = await mount(screen(before.client));
  await tick();
  await view.type('#top-up-amount', '10');
  await view.click('[data-top-up="submit"]');
  await tick();
  await view.type('[data-step-up="code"]', '123456');
  await view.click('[data-step-up="confirm"]');
  await tick();
  await view.render(screen(after.client));
  await tick();
  expect(bodyOf(before.sent, 'budget/top_up')).toHaveLength(1);
  expect(bodyOf(after.sent, 'budget/top_up')).toMatchObject([
    { recordId: TASK_ID, amountMinor: 1_000, fromMaximumMinor: 250_000 },
  ]);
});

it('a failed read of what the person may do says so, and Try again brings the buttons', async () => {
  let out = true;
  const { view } = await page(
    { deleteRequest: REQUEST },
    {
      capabilities: () =>
        out
          ? new Response(null, { status: 503 })
          : json({ ok: true, grants: [{ collection: 'task', action: 'decide' }] }),
    },
  );
  expect(view.find('[data-may="unread"]')).not.toBeNull();
  expect(view.find('[data-act="confirm-delete"]')).toBeNull();
  expect(view.find('[data-delete-request-waits]')).toBeNull();
  out = false;
  await view.click('[data-may="unread"] button');
  await tick();
  expect(view.find('[data-may="unread"]')).toBeNull();
  expect(view.find('[data-act="confirm-delete"]')).not.toBeNull();
});
