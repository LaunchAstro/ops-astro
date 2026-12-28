// SPDX-License-Identifier: AGPL-3.0-only
//
// #1443: the timer this tab shows was ended in another tab. Stop is refused, as its entry
// no longer runs, and `time.running` is asked what does. Nothing running clears the timer,
// a newer one takes its place and is stopped only by a new Stop, and with no answer the
// Stop is kept under its own id for a retry. The refusal is always said: a person who
// pressed Stop and still sees a timer is told why.

import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { TimerNotice } from '../../apps/web/src/screens/task/task-timer-notice.tsx';
import { TaskTimer } from '../../apps/web/src/screens/task/task-timer.ts';
import { OperationsClient } from '../../apps/web/src/operations/client.ts';
import { task } from './task-page-stub.tsx';

const HERE = '11111111-1111-4111-8111-111111111111';
const THERE = '22222222-2222-4222-8222-222222222222';
const START = '2026-12-24T01:00:00.000Z';
const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status });
const gone = () =>
  json({ refused: true, code: 'NOT_FOUND', names: ['timer'], fixes: ['None is running.'] }, 404);
const runs = (taskId: string | null, entryId = 'entry-b') =>
  json({ ok: true, running: taskId === null ? null : { taskId, entryId, startedAt: START } });
const started = (entryId: string) =>
  json({ recordId: null, revision: null, detail: { entryId, startedAt: START } });
/** What the person reads beside the timer. */
const said = (timer: TaskTimer): string =>
  renderToStaticMarkup(createElement(TimerNotice, { timer, state: timer.snapshot() }));
const unasked = (_answer: Response): void => {};
const flush = async () => {
  for (let turn = 0; turn < 6; turn += 1)
    // eslint-disable-next-line no-await-in-loop -- let each chained answer settle in turn
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 0);
    });
};

/** A tab whose timer runs on HERE as `entry-a`; `answer` says what the server says next. */
async function tab(answer: (path: string) => Response | Promise<Response> | undefined) {
  const sent: { readonly path: string; readonly body: Record<string, unknown> }[] = [];
  let ready = false;
  const fetch: typeof globalThis.fetch = (url, init) => {
    const path = new URL(String(url), 'http://local').pathname.replace(/^.*\/b\/alpha/u, '');
    const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
    sent.push({ path, body });
    const told = ready ? answer(path) : started('entry-a');
    const time = { entries: [], totalMinutes: 0, running: null };
    const id = String(body['recordId']);
    return Promise.resolve(told ?? json({ ok: true, task: task({ id, key: `K-${id}`, time }) }));
  };
  const timer = new TaskTimer(
    new OperationsClient({ origin: '', businessKey: 'alpha', signedIn: true, fetch }),
    () => true,
  );
  timer.start({ id: HERE });
  await flush();
  expect(timer.snapshot().binding?.running?.entryId).toBe('entry-a');
  ready = true;
  sent.length = 0;
  const stops = () => sent.filter((one) => one.path.endsWith('/time/stop')).map((one) => one.body);
  return { timer, sent, stops };
}

it('Stop on a timer that ended elsewhere, with none running, leaves Start open', async () => {
  const { timer, stops } = await tab((path) =>
    path.endsWith('/time/stop') ? gone() : path.endsWith('/time/running') ? runs(null) : undefined,
  );
  const { changed } = timer.snapshot();
  timer.stop();
  await flush();
  expect(timer.snapshot()).toMatchObject({ binding: null, attempt: null, changed: changed + 1 });
  expect(stops()).toHaveLength(1);
  expect(said(timer)).not.toContain('refused');
});

it('Stop on a timer replaced elsewhere shows the newer one and ends it only on a new Stop', async () => {
  const { timer, stops } = await tab((path) => {
    if (path.endsWith('/time/running')) return runs(THERE);
    if (path.endsWith('/task/read'))
      return json({ refused: true, code: 'NOT_FOUND', names: [], fixes: [] }, 404);
    return path.endsWith('/time/stop') ? gone() : undefined;
  });
  timer.stop();
  await flush();
  expect(timer.snapshot().attempt).toBeNull();
  expect(timer.snapshot().binding).toEqual({
    task: { id: THERE },
    running: { entryId: 'entry-b', startedAt: START },
  });
  expect(stops()).toHaveLength(1);
  expect(said(timer)).toContain('Timer change refused: that timer had already ended.');
  timer.stop();
  expect(said(timer)).not.toContain('already ended');
  await flush();
  expect(stops()[1]).toMatchObject({ taskId: THERE, expectedEntryId: 'entry-b' });
  expect(stops()[1]?.['operationId']).not.toBe(stops()[0]?.['operationId']);
});

it('with no answer to what runs, the Stop is kept and retried under its own id', async () => {
  let answered = false;
  const { timer, stops } = await tab((path) => {
    if (path.endsWith('/time/stop')) return gone();
    if (path.endsWith('/time/running')) return answered ? runs(null) : json({}, 503);
    return path.endsWith('/task/read') ? json({}, 503) : undefined;
  });
  timer.stop();
  await flush();
  expect(timer.snapshot().attempt).toMatchObject({ command: 'time.stop', status: 'refused' });
  expect(said(timer)).toContain('Timer change refused');
  expect(said(timer)).not.toContain('unknown');
  expect(timer.snapshot().binding?.running?.entryId).toBe('entry-a');
  answered = true;
  timer.retry();
  await flush();
  expect(stops()[1]?.['operationId']).toBe(stops()[0]?.['operationId']);
  expect(timer.snapshot()).toMatchObject({ binding: null, attempt: null });
});

it('a late answer to what runs cannot replace a Start made since', async () => {
  let release = unasked;
  let asks = 0;
  const { timer } = await tab((path) => {
    if (path.endsWith('/time/stop')) return gone();
    if (path.endsWith('/time/start')) return started('entry-c');
    if (!path.endsWith('/time/running')) return;
    asks += 1;
    if (asks > 1) return runs(null);
    return new Promise<Response>((resolve) => {
      release = resolve;
    });
  });
  timer.stop();
  await flush();
  timer.retry();
  await flush();
  timer.start({ id: THERE });
  await flush();
  release(runs(HERE, 'entry-old'));
  await flush();
  expect(timer.snapshot().binding?.running?.entryId).toBe('entry-c');
});
