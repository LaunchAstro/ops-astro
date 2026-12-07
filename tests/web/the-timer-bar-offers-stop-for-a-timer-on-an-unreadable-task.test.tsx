// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
//
// #636 in the bar: a person whose timer runs on a task they can no longer
// read, in a tab that never held it, presses Start on a task they can read.
// The Start is refused because a timer runs; the bar then asks `time.running`,
// shows Stop for that timer naming no task, and Stop sends the exact entry.

import { act } from 'react';
import { expect, it } from 'vitest';
import { OperationsClient } from '../../apps/web/src/operations/client.ts';
import {
  TaskTimerButton,
  TaskTimerProvider,
  TaskTimerStrip,
} from '../../apps/web/src/screens/task/task-timer-context.tsx';
import { mount } from '../surfaces/mount.tsx';

const LOST = '11111111-1111-4111-8111-111111111111';
const HERE = '22222222-2222-4222-8222-222222222222';
const START = '2026-10-09T01:00:00.000Z';
const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status });
const settle = async () => {
  await act(async () => {
    for (let turn = 0; turn < 5; turn += 1)
      // eslint-disable-next-line no-await-in-loop -- let each chained answer settle in turn
      await new Promise<void>((resolve) => {
        setTimeout(resolve, 0);
      });
  });
};

function answer(path: string): Response {
  if (path.endsWith('/time/start'))
    return json(
      {
        refused: true,
        code: 'TRANSITION_NOT_PERMITTED',
        names: ['timer'],
        fixes: ['Your timer is already running. Stop it, then start again.'],
      },
      409,
    );
  if (path.endsWith('/time/running'))
    return json({ ok: true, running: { taskId: LOST, entryId: 'entry-a', startedAt: START } });
  if (path.endsWith('/task/read'))
    return json({ refused: true, code: 'NOT_FOUND', names: [], fixes: [] }, 404);
  return json({ recordId: null, revision: null, detail: { entryId: 'entry-a', minutes: 1 } });
}

it('a refused Start shows Stop for the own timer on an unreadable task, and Stop ends it', async () => {
  const sent: { readonly path: string; readonly body: Record<string, unknown> }[] = [];
  const fetch: typeof globalThis.fetch = (url, init) => {
    const path = new URL(String(url), 'http://local').pathname;
    sent.push({ path, body: JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown> });
    return Promise.resolve(answer(path));
  };
  const client = new OperationsClient({ origin: '', businessKey: 'alpha', signedIn: true, fetch });
  const view = await mount(
    <TaskTimerProvider client={client} grantKey="owner-a">
      <TaskTimerButton task={{ id: HERE, key: 'Here-1', title: 'Readable work' }} busy={false} />
      <TaskTimerStrip onSelect={() => {}} />
    </TaskTimerProvider>,
  );
  // Nothing is asked until the person acts.
  expect(sent).toHaveLength(0);
  await view.click('button.btn[data-timer]');
  await settle();
  expect(view.find('.appbar__timer')?.textContent).toContain('Stop');
  expect(view.find('[data-task-timer-task]')?.textContent).toBe('Task unavailable');
  // No key to open, so the name is words, not a link.
  expect(view.find('a[data-task-timer-task]')).toBeNull();
  const elapsed = view.find('[data-task-timer-elapsed]') as HTMLElement | null;
  expect(elapsed?.dataset['startedAt']).toBe(START);
  await view.click('.appbar__timer');
  await settle();
  const stops = sent.filter((one) => one.path.endsWith('/time/stop'));
  expect(stops.map((one) => [one.body['taskId'], one.body['expectedEntryId']])).toEqual([
    [LOST, 'entry-a'],
  ]);
  expect(view.find('.appbar__timer')?.textContent).toContain('Start timer');
  await view.unmount();
});
