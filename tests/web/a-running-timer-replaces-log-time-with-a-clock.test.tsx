// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
//
// While a timer runs on the task, the panel's Log time box and Log button give
// way to a live count-up clock beside Stop; when it stops, Log time returns
// with whatever was typed in it before the start.

import { act } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { OperationsClient } from '../../apps/web/src/operations/client.ts';
import { TaskTimerProvider } from '../../apps/web/src/screens/task/task-timer-context.tsx';
import { TimeLog } from '../../apps/web/src/screens/task/Time.tsx';
import { mount } from '../surfaces/mount.tsx';

const TASK = '11111111-1111-4111-8111-111111111111';
const START = '2026-12-07T01:00:00.000Z';
const json = (value: unknown) => new Response(JSON.stringify(value), { status: 200 });
const settle = async () => {
  await act(async () => {
    for (let turn = 0; turn < 5; turn += 1)
      // eslint-disable-next-line no-await-in-loop -- let each chained answer settle in turn
      await vi.advanceTimersByTimeAsync(0);
  });
};

beforeEach(() => {
  vi.useFakeTimers({
    toFake: ['Date', 'setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'],
  });
  vi.setSystemTime(new Date('2026-12-07T01:12:34.000Z'));
});
afterEach(() => {
  vi.useRealTimers();
});

async function timeLog() {
  const fetch: typeof globalThis.fetch = (url) => {
    const path = new URL(String(url), 'http://local').pathname;
    return Promise.resolve(
      json({
        recordId: null,
        revision: null,
        detail: path.endsWith('/time/start')
          ? { entryId: 'e-1', startedAt: START }
          : { entryId: 'e-1', minutes: 13 },
      }),
    );
  };
  const client = new OperationsClient({ origin: '', businessKey: 'alpha', signedIn: true, fetch });
  return await mount(
    <TaskTimerProvider client={client} grantKey="owner-a">
      <TimeLog
        client={client}
        taskId={TASK}
        taskKey="T-1"
        taskTitle="Write the April newsletter"
        time={{ entries: [], running: null, totalMinutes: 0 }}
        estimateMinutes={null}
        showAll={false}
        onShowAll={() => {}}
        onChanged={() => {}}
      />
    </TaskTimerProvider>,
  );
}

it('a running timer shows a ticking clock where Log time was, and Log time comes back on Stop', async () => {
  const view = await timeLog();
  const shown = (selector: string): boolean => {
    const found = view.host.querySelector(selector);
    return found !== null && found.closest('[hidden]') === null;
  };
  expect(shown('input[data-time-log]')).toBe(true);
  expect(view.find('[data-time-running-clock]')).toBeNull();
  await view.type('input[data-time-log]', '20m before the timer');
  await view.click('[data-timer]');
  await settle();
  expect(shown('input[data-time-log]')).toBe(false);
  expect(shown('[data-time-log-add]')).toBe(false);
  expect(view.find('[data-time-running-clock]')?.textContent).toBe('0:12:34');
  await act(async () => {
    await vi.advanceTimersByTimeAsync(2000);
  });
  expect(view.find('[data-time-running-clock]')?.textContent).toBe('0:12:36');
  await view.click('[data-timer]');
  await settle();
  expect(view.find('[data-time-running-clock]')).toBeNull();
  expect(shown('input[data-time-log]')).toBe(true);
  // What was typed before the start is still there.
  expect((view.find('input[data-time-log]') as HTMLInputElement).value).toBe(
    '20m before the timer',
  );
  await view.unmount();
});
