// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
import { afterEach, expect, it } from 'vitest';
import { KEY, panel, serving } from './panel-fields-support.tsx';
import { unmountAll } from './perspective-support.tsx';
import { found, page, TASK_ID, tick } from './task-page-stub.tsx';

afterEach(unmountAll);

const parent = {
  estimateMinutes: 60,
  time: {
    entries: [],
    running: null,
    totalMinutes: 15,
    rollup: { estimateMinutes: 120, actualMinutes: 135 },
  },
};

it('shows the total and burn on the panel but edits only the parent estimate', async () => {
  const { client, sent } = serving(parent);
  const view = await panel(client);
  expect(view.find('[data-time-total]')?.textContent).toBe('2h 15m of 2h');
  expect(view.find('[data-time-burn][data-danger="true"]')).not.toBeNull();
  expect(view.host.querySelector<HTMLSelectElement>('#panel-field-estimate')?.value).toBe('60');
  await view.choose('#panel-field-estimate', '30');
  await tick();
  expect(sent[0]).toMatchObject({
    to: '/task/update',
    body: { recordId: TASK_ID, fields: { estimated_minutes: 30 } },
  });
});

it('uses the same totals on the task page, including when only a subtask has an estimate', async () => {
  const view = await page(KEY, found({ ...parent, estimateMinutes: null }));
  expect(view.find('[data-time-total]')?.textContent).toBe('2h 15m of 2h');
  expect(view.find('[data-time-burn][data-danger="true"]')).not.toBeNull();
});

it('logs only the new duration on the open task when the summary includes subtasks', async () => {
  const { client, sent } = serving(parent);
  const view = await panel(client);
  await view.type('[data-time-log]', '20m');
  await view.click('[data-time-log-add]');
  await tick();
  expect(sent[0]).toMatchObject({
    to: '/time/log',
    body: { taskId: TASK_ID, duration: '20m' },
  });
});
