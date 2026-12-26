// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
//
// Leaving a task stops its timer. One left while its Start is still out has no
// entry to stop yet (#3797), so the timer stops that entry once, when the Start
// answers, and nothing else: not another task's, and nothing at all when the
// Start is refused or its answer is lost.

import { afterEach, describe, expect, it } from 'vitest';
import { App } from '../../apps/web/src/App.tsx';
import { OperationsClient } from '../../apps/web/src/operations/client.ts';
import { TaskTimer } from '../../apps/web/src/screens/task/task-timer.ts';
import { SessionStore, tabStorage } from '../../apps/web/src/session/token.ts';
import { memoryStorage } from '../surfaces/memory-storage.ts';
import { json, mount, unmountAll } from './perspective-support.tsx';
import { task, tick } from './task-page-stub.tsx';

afterEach(unmountAll);

const HERE = '11111111-1111-4111-8111-111111111111';
const THERE = '22222222-2222-4222-8222-222222222222';
const STARTED = '2026-12-24T01:00:00.000Z';
const landed = () =>
  json({
    recordId: null,
    revision: null,
    detail: { entryId: 'entry-a', startedAt: STARTED, minutes: 0 },
  });

/** A server that holds the first Start until `answer`, and records every time command. */
function server() {
  const sent: { readonly to: string; readonly body: Record<string, unknown> }[] = [];
  let answer: ((told: Response | Error) => void) | undefined;
  const first = new Promise<Response>((resolve, reject) => {
    answer = (told) => (told instanceof Error ? reject(told) : resolve(told));
  });
  let starts = 0;
  const fetch: typeof globalThis.fetch = async (url, init) => {
    const to = String(url).replace(/^.*?(\/[a-z]+\/[a-z_]+)$/u, '$1');
    if (to === '/time/start' || to === '/time/stop')
      sent.push({ to, body: JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown> });
    if (to === '/time/start') {
      starts += 1;
      return starts === 1 ? await first : landed();
    }
    if (to === '/time/stop') return landed();
    if (to === '/person/list') return json({ ok: true, persons: [] });
    if (to === '/task/board') return json({ ok: true, tasks: [] });
    if (to === '/task/queue') return json({ ok: true, queue: [], alerts: [], outages: [] });
    if (to === '/task/read')
      return json({
        ok: true,
        task: task({ time: { entries: [], running: null, totalMinutes: 0 } }),
      });
    if (String(url).includes('/live')) return new Response(null, { status: 404 });
    return json({ ok: false });
  };
  const stops = () => sent.filter((one) => one.to === '/time/stop').map((one) => one.body);
  return { fetch, sent, stops, answer: (told: Response | Error) => answer?.(told) };
}

/** A timer whose Start on HERE is still out. */
function starting() {
  const at = server();
  const client = new OperationsClient({
    origin: '',
    businessKey: 'alpha',
    signedIn: true,
    fetch: at.fetch,
  });
  const timer = new TaskTimer(client, () => true);
  timer.start({ id: HERE });
  return { ...at, timer };
}

describe('a Start left before it answers', () => {
  it('is stopped once it has, once, by the entry it made', async () => {
    const { timer, stops, answer } = starting();
    timer.leave(HERE);
    timer.leave(HERE);
    expect(stops()).toHaveLength(0);
    answer(landed());
    await tick();
    expect(stops()).toMatchObject([{ taskId: HERE, expectedEntryId: 'entry-a' }]);
    expect(timer.snapshot()).toMatchObject({ binding: null, attempt: null });
  });

  it('runs on when another task is the one left', async () => {
    const { timer, stops, answer } = starting();
    timer.leave(THERE);
    answer(landed());
    await tick();
    expect(stops()).toHaveLength(0);
    expect(timer.snapshot().binding?.running?.entryId).toBe('entry-a');
  });

  it('sends no Stop when it is refused, and none for the next task’s timer', async () => {
    const { timer, stops, answer } = starting();
    timer.leave(HERE);
    answer(json({ refused: true, code: 'NOT_FOUND', names: ['task'], fixes: [] }, 404));
    await tick();
    expect(stops()).toHaveLength(0);
    timer.dismiss();
    timer.start({ id: THERE });
    await tick();
    expect(stops()).toHaveLength(0);
    expect(timer.snapshot().binding?.task.id).toBe(THERE);
  });

  it('sends no Stop when its answer is lost, nor after the person retries it', async () => {
    const { timer, sent, stops, answer } = starting();
    timer.leave(HERE);
    answer(new TypeError('Synthetic lost answer'));
    await tick();
    expect(stops()).toHaveLength(0);
    timer.retry();
    await tick();
    const [first, again] = sent.map((one) => one.body['operationId']);
    expect(again).toBe(first);
    expect(stops()).toHaveLength(0);
    expect(timer.snapshot().binding?.running?.entryId).toBe('entry-a');
  });
});

it('closing the dock’s task panel during a slow Start stops the entry once it has started', async () => {
  const { fetch, sent, stops, answer } = server();
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1100 });
  Object.defineProperty(window, 'innerHeight', { configurable: true, value: 1000 });
  const session = { portal: null, token: 'tok', businessKey: 'alpha', email: 'mia@alpha.local' };
  const view = await mount(
    <App
      path="/task/Proj-Verity-Pacing"
      navigate={() => {}}
      sessions={new SessionStore(memoryStorage({ 'ops-astro.session': JSON.stringify(session) }))}
      gotrueUrl="http://identity.invalid"
      apiOrigin=""
      fetch={fetch}
      storage={tabStorage()}
    />,
  );
  await tick();
  await view.click('#perspective-panel-team [data-panel-door="log"]');
  await tick();
  await view.click('.dpanel[data-panel-id="task"] [data-task-panel] [data-timer]');
  expect(sent.map((one) => one.to)).toStrictEqual(['/time/start']);
  await view.click('.dpanel[data-panel-id="task"] [data-act="close"]');
  await tick();
  expect(stops()).toHaveLength(0);
  answer(landed());
  await tick();
  expect(stops()).toMatchObject([{ expectedEntryId: 'entry-a' }]);
});
