// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
import { expect, it } from 'vitest';
import { pathTo } from '../../apps/web/src/routes.ts';
import { draftApp, tick, type Sent } from './projects-draft-app-support.tsx';
import { task } from './task-page-stub.tsx';

const TASK = '11111111-1111-4111-8111-111111111111';
const ENTRY = '22222222-2222-4222-8222-222222222222';
const START = '2026-12-10T01:00:00.000Z';
const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status });

function server(write: boolean, running = true) {
  const state = { write, running };
  const reply = (request: Sent): Promise<Response> | undefined => {
    if (request.path === '/session/capabilities')
      return Promise.resolve(
        json({
          ok: true,
          grants: [
            { collection: 'task', action: 'read' },
            ...(state.write ? [{ collection: 'time', action: 'write' }] : []),
          ],
        }),
      );
    if (request.path === '/time/running')
      return Promise.resolve(
        json({
          ok: true,
          running: state.running ? { taskId: TASK, entryId: ENTRY, startedAt: START } : null,
        }),
      );
    if (request.path === '/task/read')
      return Promise.resolve(json({ refused: true, code: 'NOT_FOUND', names: [], fixes: [] }, 404));
    if (request.path === '/time/stop') {
      if (!state.write)
        return Promise.resolve(
          json({ refused: true, code: 'SCOPE_NOT_GRANTED', names: [], fixes: [] }, 403),
        );
      state.running = false;
      return Promise.resolve(
        json({ recordId: null, revision: null, detail: { entryId: ENTRY, minutes: 1 } }),
      );
    }
    return undefined;
  };
  return { state, reply };
}

it('an empty tab finds its running timer on an unreadable task and Stop sends that exact entry', async () => {
  const api = server(true);
  const app = await draftApp({ reply: api.reply });
  await tick();
  expect(app.sent.filter((one) => one.path === '/time/running')).toHaveLength(1);
  expect(app.view.find('.appbar__timer')?.textContent).toContain('Stop');
  expect(app.view.find('[data-task-timer-task]')?.textContent).toBe('Task unavailable');
  expect(app.view.find('a[data-task-timer-task]')).toBeNull();
  expect(
    (app.view.find('[data-task-timer-elapsed]') as HTMLElement | null)?.dataset['startedAt'],
  ).toBe(START);
  await app.view.click('.appbar__timer');
  await tick();
  const stops = app.sent.filter((one) => one.path === '/time/stop');
  expect(stops).toHaveLength(1);
  expect(stops[0]?.body).toMatchObject({ taskId: TASK, expectedEntryId: ENTRY });
  expect(app.view.find('.appbar__timer')?.textContent).toContain('Start timer');
  expect(app.sent.filter((one) => one.path === '/time/running')).toHaveLength(1);
});

it('a person without time write sees the running timer and a reason instead of Stop', async () => {
  const api = server(false);
  const app = await draftApp({ reply: api.reply });
  await tick();
  expect(app.view.find('[data-task-timer-task]')?.textContent).toBe('Task unavailable');
  expect(app.view.find('[data-task-timer-elapsed]')).not.toBeNull();
  expect(app.view.find('.appbar__timer')).toBeNull();
  expect(app.view.find('[data-task-timer-strip]')?.textContent).toContain(
    'You no longer have permission to stop this timer.',
  );
  expect(app.sent.filter((one) => one.path === '/time/stop')).toHaveLength(0);
});

it('a refreshed session that lost time write withdraws Stop while keeping its timer visible', async () => {
  const api = server(true);
  const app = await draftApp({ reply: api.reply });
  await tick();
  expect(app.view.find('.appbar__timer')?.textContent).toContain('Stop');
  api.state.write = false;
  await app.rebindTransport();
  await tick();
  expect(app.view.find('.appbar__timer')).toBeNull();
  expect(app.view.find('[data-task-timer-elapsed]')).not.toBeNull();
  expect(app.view.find('[data-task-timer-strip]')?.textContent).toContain(
    'You no longer have permission to stop this timer.',
  );
});

it('an idle timer is checked once across ordinary rerenders', async () => {
  const app = await draftApp({ reply: server(true, false).reply });
  await tick();
  await app.view.render(app.element);
  await tick();
  expect(app.sent.filter((one) => one.path === '/time/running')).toHaveLength(1);
  expect(app.view.find('.appbar__timer')?.textContent).toContain('Start timer');
});

it('a Stop refused after a live grant loss stays unavailable after dismissing the refusal', async () => {
  const api = server(true);
  const app = await draftApp({ reply: api.reply });
  await tick();
  api.state.write = false;
  await app.view.click('.appbar__timer');
  await tick();
  expect(app.view.find('.appbar__timer')).toBeNull();
  expect(app.view.find('[data-task-timer-strip]')?.textContent).toContain(
    'You no longer have permission to stop this timer.',
  );
  const dismiss = app.view.all('button').find((button) => button.textContent === 'Dismiss refusal');
  expect(dismiss).not.toBeUndefined();
  expect(app.view.find('[data-task-timer-retry]')).toBeNull();
  await app.view.click('[data-task-timer-notice] button:last-child');
  expect(app.view.find('.appbar__timer')).toBeNull();
  expect(app.view.find('[data-task-timer-elapsed]')).not.toBeNull();
  expect(app.sent.filter((one) => one.path === '/time/stop')).toHaveLength(1);
  api.state.write = true;
  await app.rebindTransport();
  await tick();
  expect(app.view.find('.appbar__timer')?.textContent).toContain('Stop');
});

async function readableTimer(write: boolean) {
  const api = server(write);
  const app = await draftApp({
    path: pathTo('agency:task-detail', { key: 'Readable-timer' }),
    reply: (request) =>
      request.path === '/task/read'
        ? Promise.resolve(
            json({
              ok: true,
              task: task({
                id: TASK,
                key: 'Readable-timer',
                time: {
                  entries: [],
                  totalMinutes: 0,
                  running: { entryId: ENTRY, startedAt: START },
                },
              }),
            }),
          )
        : api.reply(request),
  });
  await tick();
  return { ...app, state: api.state };
}

it('a readable task keeps its clock and explains why Stop is absent without time write', async () => {
  const app = await readableTimer(false);
  expect(app.view.find('[data-time-running-clock]')).not.toBeNull();
  expect(app.view.find('.ttime__timer [data-timer]')).toBeNull();
  expect(app.view.find('.ttime__timer')?.textContent).toContain(
    'You no longer have permission to stop this timer.',
  );
  expect(app.sent.filter((one) => one.path === '/time/stop')).toHaveLength(0);
});

it('the task page keeps a refused Stop unavailable after dismissal until permission returns', async () => {
  const app = await readableTimer(true);
  expect(app.view.find('.ttime__timer [data-timer]')?.textContent).toContain('Stop');
  app.state.write = false;
  await app.view.click('.ttime__timer [data-timer]');
  await tick();
  expect(app.view.find('.ttime__timer [data-timer]')).toBeNull();
  expect(app.view.find('.ttime__timer')?.textContent).toContain(
    'You no longer have permission to stop this timer.',
  );
  await app.view.click('[data-task-timer-notice] button:last-child');
  expect(app.view.find('.ttime__timer [data-timer]')).toBeNull();
  expect(app.view.find('[data-time-running-clock]')).not.toBeNull();
  expect(app.view.find('[data-task-timer-retry]')).toBeNull();
  expect(app.sent.filter((one) => one.path === '/time/stop')).toHaveLength(1);
  await app.rebindTransport();
  await tick();
  expect(app.view.find('.ttime__timer [data-timer]')).toBeNull();
  app.state.write = true;
  await app.rebindTransport();
  await tick();
  expect(app.view.find('.ttime__timer [data-timer]')?.textContent).toContain('Stop');
});
