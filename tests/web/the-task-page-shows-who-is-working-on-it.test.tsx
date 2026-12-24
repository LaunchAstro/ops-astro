// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
//
// Spec #3649, ticket #3659 (owner decisions Q76 and Q77): the task's time
// section shows who else is working on it now. A staff reader's answer names
// them alone, so they see a name and a working marker and no clock; an owner
// or admin's answer carries each start, so they see it count up.
import { act } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import type { TaskTimeView } from '../../packages/core-wire/src/index.ts';
import { OperationsClient } from '../../apps/web/src/operations/client.ts';
import { TimeLog } from '../../apps/web/src/screens/task/Time.tsx';
import { mount, type Mounted } from '../surfaces/mount.tsx';

const NOAH = { personId: '22222222-2222-4222-8222-222222222222', name: 'Noah Example' };
const client = new OperationsClient({
  origin: '',
  businessKey: 'alpha',
  signedIn: true,
  fetch: () => new Promise<Response>(() => {}),
});
const mounted: Mounted[] = [];
afterEach(async () => {
  for (const view of mounted.splice(0)) {
    // eslint-disable-next-line no-await-in-loop -- unmount in order.
    await view.unmount();
  }
  vi.useRealTimers();
});

async function show(time: TaskTimeView): Promise<Mounted> {
  const view = await mount(
    <TimeLog
      client={client}
      taskId="11111111-1111-4111-8111-111111111111"
      time={time}
      estimateMinutes={null}
      showAll={false}
      onShowAll={() => {}}
      onChanged={() => {}}
    />,
  );
  mounted.push(view);
  return view;
}
const base: TaskTimeView = { entries: [], running: null, totalMinutes: 0 };

it('staff: a teammate working on the task shows by name with a working marker and no clock', async () => {
  const view = await show({ ...base, othersWorking: [{ person: NOAH }] });
  const row = view.find(`[data-other-working="${NOAH.personId}"]`);
  expect(row?.textContent).toContain('Noah Example');
  expect(row?.querySelector('[data-working-marker]')).not.toBeNull();
  expect(row?.querySelector('[data-others-working-clock]')).toBeNull();
  expect(row?.textContent).not.toMatch(/\d+:\d{2}:\d{2}/u);
});

it('owner or admin: a teammate working on the task counts up from their start', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-12-22T10:00:05Z'));
  const view = await show({
    ...base,
    othersWorking: [{ person: NOAH, startedAt: '2026-12-22T10:00:00Z' }],
  });
  const clock = () => view.find('[data-others-working-clock]')?.textContent;
  expect(clock()).toBe('0:00:05');
  await act(async () => {
    await vi.advanceTimersByTimeAsync(2_000);
  });
  expect(clock()).toBe('0:00:07');
  expect(view.find('[data-working-marker]')).toBeNull();
});

it('no one else working draws nothing, and an answer without the field draws nothing', async () => {
  expect((await show({ ...base, othersWorking: [] })).find('[data-others-working]')).toBeNull();
  expect((await show(base)).find('[data-others-working]')).toBeNull();
});
