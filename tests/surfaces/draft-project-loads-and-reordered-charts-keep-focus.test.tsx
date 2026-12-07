// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
import { expect, it } from 'vitest';
import { LineChart } from '../../packages/ui/src/kit/chart-line.tsx';
import { DonutChart } from '../../packages/ui/src/kit/chart-radial.tsx';
import { OperationsClient } from '../../apps/web/src/operations/client.ts';
import { DraftFields } from '../../apps/web/src/screens/task/DraftFields.tsx';
import { emptyDraft } from '../../apps/web/src/screens/task/task-draft.ts';
import { focus, resize, standInResizeObserver } from './chart-driver.tsx';
import { mount } from './mount.tsx';

standInResizeObserver();

it('a fresh draft draws no Project control and reads no projects', async () => {
  const reads: string[] = [];
  const client = new OperationsClient({
    origin: '',
    businessKey: 'alpha',
    signedIn: true,
    // eslint-disable-next-line require-await -- a fetch stand-in answers as a promise
    fetch: async (input) => {
      reads.push(String(input));
      return Response.json({ ok: true, tasks: [] });
    },
  });
  const view = await mount(
    <DraftFields
      client={client}
      draft={emptyDraft(null)}
      put={() => {}}
      name={{ current: null }}
      locked={false}
    />,
  );
  expect(view.find('#panel-draft-board-control')).toBeNull();
  expect(view.text()).not.toContain('Project');
  expect(reads).toEqual([]);
});

it('a reordered line chart keeps its tab stop on the focused point', async () => {
  // eslint-disable-next-line unicorn/consistent-function-scoping -- each case draws its own chart
  const chart = (labels: string[]) => (
    <LineChart
      name="Replies"
      labels={labels}
      series={[{ label: 'Replies', values: labels.map((label) => (label === 'Tue' ? 55 : 10)) }]}
    />
  );
  const view = await mount(chart(['Mon', 'Tue']));
  await resize(600);
  const tue = view.all('.chart__hit')[1];
  await focus(tue);
  await view.render(chart(['Tue', 'Mon']));
  expect(document.activeElement).toBe(tue);
  expect(view.all('.chart__hit').map((point) => point.getAttribute('tabindex'))).toEqual([
    '0',
    '-1',
  ]);
  expect(view.find('[role=tooltip]')?.textContent).toBe('TueReplies 55');
});

it('a reordered donut keeps its tab stop on the focused slice', async () => {
  // eslint-disable-next-line unicorn/consistent-function-scoping -- each case draws its own chart
  const chart = (labels: string[]) => (
    <DonutChart
      name="Spend"
      centre="65"
      centreLabel="Total"
      slices={labels.map((label) => ({ label, value: label === 'Tue' ? 55 : 10 }))}
    />
  );
  const view = await mount(chart(['Mon', 'Tue']));
  const tue = view.all('.chart__slice')[1];
  await focus(tue);
  await view.render(chart(['Tue', 'Mon']));
  expect(document.activeElement).toBe(tue);
  expect(view.all('.chart__slice').map((point) => point.getAttribute('tabindex'))).toEqual([
    '0',
    '-1',
  ]);
  expect(view.find('[role=tooltip]')?.textContent).toContain('TueValue 55');
});
