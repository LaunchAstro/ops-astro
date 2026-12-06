// SPDX-License-Identifier: AGPL-3.0-only
//
// #636: a person who lost read access to the task their timer runs against
// had no way in the app to stop it. A tab that never held the timer (a new
// tab, another device) learnt of it only from `task.read`, which is refused
// them, and a second Start's refusal names no task. `recover()` asks
// `time.running` for the person's own timer, binds it by its ids alone, and
// reads the task for its label: a refusal leaves the id only, and Stop still
// sends the exact entry.

import { expect, it } from 'vitest';
import { TaskTimer } from '../../apps/web/src/screens/task/task-timer.ts';
import { OperationsClient } from '../../apps/web/src/operations/client.ts';
import { task } from './task-page-stub.tsx';

const ID = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const START = '2026-10-09T01:00:00.000Z';
const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status });
const running = (taskId: string | null) =>
  json({
    ok: true,
    running: taskId === null ? null : { taskId, entryId: 'entry-a', startedAt: START },
  });
const readable = () =>
  json({
    ok: true,
    task: task({
      id: ID,
      key: 'Timer-A',
      title: 'Alpha work',
      time: { entries: [], totalMinutes: 0, running: { entryId: 'entry-a', startedAt: START } },
    }),
  });
const denied = () => json({ refused: true, code: 'NOT_FOUND', names: [], fixes: [] }, 404);
const stopped = () =>
  json({ recordId: null, revision: null, detail: { entryId: 'entry-a', minutes: 1 } });
const alreadyRunning = () =>
  json(
    {
      refused: true,
      code: 'TRANSITION_NOT_PERMITTED',
      names: ['timer'],
      fixes: ['Your timer is already running. Stop it, then start again.'],
    },
    409,
  );
const noRelease = (_answer: Response): void => {};
const flush = async () => {
  for (let turn = 0; turn < 5; turn += 1)
    // eslint-disable-next-line no-await-in-loop -- let each chained answer settle in turn
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 0);
    });
};

function controller(answer: (path: string) => Response | Promise<Response>) {
  const sent: { readonly path: string; readonly body: Record<string, unknown> }[] = [];
  const fetch: typeof globalThis.fetch = (url, init) => {
    const path = new URL(String(url), 'http://local').pathname;
    sent.push({ path, body: JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown> });
    return Promise.resolve(answer(path));
  };
  const timer = new TaskTimer(
    new OperationsClient({ origin: '', businessKey: 'alpha', signedIn: true, fetch }),
    () => true,
  );
  return { timer, sent, fetch };
}

it('finds the own timer on a task no longer readable, by its id alone, and Stop sends its exact entry', async () => {
  const { timer, sent } = controller((path) => {
    if (path.endsWith('/time/running')) return running(ID);
    if (path.endsWith('/task/read')) return denied();
    return stopped();
  });
  await timer.recover();
  await flush();
  expect(timer.snapshot().binding).toEqual({
    task: { id: ID },
    running: { entryId: 'entry-a', startedAt: START },
  });
  timer.stop();
  await flush();
  const stops = sent.filter((one) => one.path.endsWith('/time/stop'));
  expect(stops.map((one) => [one.body['taskId'], one.body['expectedEntryId']])).toEqual([
    [ID, 'entry-a'],
  ]);
  expect(timer.snapshot().binding).toBeNull();
  expect(timer.snapshot().attempt).toBeNull();
});

it('labels a recovered timer whose task is still readable from the task read', async () => {
  const { timer } = controller((path) =>
    path.endsWith('/time/running') ? running(ID) : readable(),
  );
  await timer.recover();
  await flush();
  expect(timer.snapshot().binding?.task).toEqual({ id: ID, key: 'Timer-A', title: 'Alpha work' });
});

it('binds nothing when no timer runs, and never asks over a timer this tab already holds', async () => {
  const idle = controller(() => running(null));
  await idle.timer.recover();
  expect(idle.timer.snapshot().binding).toBeNull();
  const held = controller((path) =>
    path.endsWith('/time/start')
      ? json({ recordId: null, revision: null, detail: { entryId: 'entry-b', startedAt: START } })
      : running(OTHER),
  );
  held.timer.start({ id: ID });
  await flush();
  await held.timer.recover();
  expect(held.sent.filter((one) => one.path.endsWith('/time/running'))).toHaveLength(0);
  expect(held.timer.snapshot().binding?.running?.entryId).toBe('entry-b');
});

it('a Start refused because a timer already runs elsewhere shows that timer, ready to stop', async () => {
  const { timer, sent } = controller((path) => {
    if (path.endsWith('/time/start')) return alreadyRunning();
    if (path.endsWith('/time/running')) return running(OTHER);
    if (path.endsWith('/task/read')) return denied();
    return stopped();
  });
  timer.start({ id: ID, key: 'Timer-A', title: 'Alpha work' });
  await flush();
  expect(timer.snapshot().binding).toEqual({
    task: { id: OTHER },
    running: { entryId: 'entry-a', startedAt: START },
  });
  // The refusal is answered by the timer now shown; Stop is open at once.
  expect(timer.snapshot().attempt).toBeNull();
  timer.stop();
  await flush();
  expect(
    sent.filter((one) => one.path.endsWith('/time/stop')).map((one) => one.body['taskId']),
  ).toEqual([OTHER]);
});

it('an answer that arrives after a Start began cannot replace the new binding', async () => {
  let release = noRelease;
  const { timer } = controller((path) =>
    path.endsWith('/time/running')
      ? new Promise<Response>((resolve) => {
          release = resolve;
        })
      : json({ recordId: null, revision: null, detail: { entryId: 'entry-b', startedAt: START } }),
  );
  const recovering = timer.recover();
  timer.start({ id: ID });
  await flush();
  release(running(OTHER));
  await recovering;
  await flush();
  expect(timer.snapshot().binding?.task.id).toBe(ID);
  expect(timer.snapshot().binding?.running?.entryId).toBe('entry-b');
});

it('an answer that arrives after a Start and its Stop cannot bring the stopped timer back', async () => {
  let release = noRelease;
  const { timer, sent } = controller((path) => {
    if (path.endsWith('/time/running'))
      return new Promise<Response>((resolve) => {
        release = resolve;
      });
    if (path.endsWith('/time/start'))
      return json({
        recordId: null,
        revision: null,
        detail: { entryId: 'entry-b', startedAt: START },
      });
    return json({ recordId: null, revision: null, detail: { entryId: 'entry-b', minutes: 1 } });
  });
  const recovering = timer.recover();
  timer.start({ id: ID });
  await flush();
  timer.stop();
  await flush();
  expect(timer.snapshot().binding).toBeNull();
  release(running(OTHER));
  await recovering;
  await flush();
  expect(timer.snapshot().binding).toBeNull();
  expect(sent.filter((one) => one.path.endsWith('/task/read'))).toHaveLength(0);
});

it('an answer that arrives after a new sign-in cannot bind the timer', async () => {
  let release = noRelease;
  const { timer, fetch } = controller((path) =>
    path.endsWith('/time/running')
      ? new Promise<Response>((resolve) => {
          release = resolve;
        })
      : denied(),
  );
  const recovering = timer.recover();
  timer.rebind(new OperationsClient({ origin: '', businessKey: 'alpha', signedIn: true, fetch }));
  release(running(OTHER));
  await recovering;
  await flush();
  expect(timer.snapshot().binding).toBeNull();
});

it('holds nothing of the task but its id while the label read is still unanswered', async () => {
  let release = noRelease;
  const { timer } = controller((path) =>
    path.endsWith('/time/running')
      ? running(ID)
      : new Promise<Response>((resolve) => {
          release = resolve;
        }),
  );
  await timer.recover();
  await flush();
  const bound = { task: { id: ID }, running: { entryId: 'entry-a', startedAt: START } };
  expect(timer.snapshot().binding).toStrictEqual(bound);
  release(denied());
  await flush();
  expect(timer.snapshot().binding).toStrictEqual(bound);
});
