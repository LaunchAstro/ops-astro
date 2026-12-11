// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
import { act } from 'react';
import { expect, it } from 'vitest';
import { section } from './time-section-support.tsx';
import { tick } from './task-page-stub.tsx';

const time = {
  entries: [
    {
      id: 'entry-one',
      startedAt: '2026-12-10T01:00:00Z',
      endedAt: '2026-12-10T02:30:00Z',
      minutes: 90,
      note: 'Recorded work',
      adHoc: false,
      source: 'log' as const,
    },
  ],
  running: null,
  totalMinutes: 90,
};

it('keeps the compact total visible while its more button folds real entries', async () => {
  const { view } = await section(time, time, 60, true);
  expect(view.find('[data-time-total]')?.textContent).toContain('1h 30m of 1h');
  expect((view.find('[data-time-burn]') as HTMLElement | null)?.dataset['danger']).toBe('true');
  expect(view.find('[data-time-entry]')).toBeNull();
  await view.click('[aria-label="Time entries"]');
  expect(view.find('[data-time-entry="entry-one"]')?.textContent).toContain('Recorded work');
  await view.click('[aria-label="Time entries"]');
  expect(view.find('[data-time-entry]')).toBeNull();
});

it('sends the compact duration and drives the shared Start and Stop controls', async () => {
  const next = { ...time, running: { entryId: 'e-run', startedAt: '2026-12-10T01:00:00Z' } };
  const { view, sent } = await section(time, next, 60, true);
  await view.type('[data-time-log]', '1h 30m');
  await view.click('[data-time-log-add]');
  expect(sent.find((entry) => entry.command === 'time.log')?.body).toMatchObject({
    duration: '1h 30m',
  });
  await view.click('[data-timer]');
  await tick();
  expect(view.find('[data-timer]')?.textContent).toContain('Stop');
  await act(() => (view.find('[data-timer]') as HTMLButtonElement).click());
  await tick();
  expect(sent.map((entry) => entry.command)).toContain('time.start');
  expect(sent.map((entry) => entry.command)).toContain('time.stop');
});
