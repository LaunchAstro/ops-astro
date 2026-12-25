// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment jsdom
import { expect, it, onTestFinished } from 'vitest';
import { BoardEditServer, ROW, TASK, held, open, retry, submit } from './p05-board-edit-support.ts';
import { json } from './p05-assignment-http.ts';
import {
  PERSON,
  assignmentAnswer,
  assignmentApp,
  assignmentWorld,
  chooseAssignment,
  deferredAnswer,
  expectHeldCopy,
  retryAssignment,
} from './p05-assignment-recovery-support.tsx';

const edit = '[data-board-edit-recovery]';
const assignment = '[data-assignment-recovery]';

// The Stage column left the board (#3408); due date and estimate are the cell
// editors people still reach, so they carry the saving case.
it.each(['due', 'estimate'] as const)(
  'keeps recovery off the board while saving %s',
  async (kind) => {
    const world = new BoardEditServer('none');
    const reply = deferredAnswer();
    world.deferWrite = reply.promise;
    const refresh = deferredAnswer();
    const fetch = world.fetch;
    let refreshing = false;
    world.fetch = (input, init) => {
      if (world.writes.length > 0 && String(input).endsWith('/task/board')) {
        refreshing = true;
        return refresh.promise;
      }
      return fetch(input, init);
    };
    const app = await open(world);
    const row = app.view.find(ROW);
    await submit(app, kind);
    held(app.storage, world.writes[0]!.body['operationId']);
    expect(app.view.find(edit)).toBeNull();
    await app.act(() => reply.release(json({ recordId: TASK, revision: 5, detail: {} })));
    await app.tick();
    expect(refreshing).toBe(true);
    expect(app.view.find(edit)).toBeNull();
    expect(app.view.find(ROW)).toBe(row);
    const board = await fetch('/api/b/alpha/task/board');
    await app.act(() => refresh.release(board));
    await app.tick();
    expect(app.view.find(ROW)).toBe(row);
    expect(app.view.find(ROW + ` td[data-key="${kind}"]`)?.textContent).toBe(
      kind === 'due' ? 'Overdue · 12 Oct' : '—',
    );
    expect(world.applications).toHaveLength(1);
  },
);

it('keeps recovery off the board while saving an assignment', async () => {
  const world = assignmentWorld('none');
  const reply = deferredAnswer();
  world.delayWrite(reply.promise);
  const app = await assignmentApp(world, undefined, 'board');
  onTestFinished(() => app.view.unmount());
  const row = app.view.find(ROW);
  await chooseAssignment(app, 'board', PERSON);
  expectHeldCopy(app.storage, world.writes[0]!);
  expect(app.view.find(assignment)).toBeNull();
  await app.act(() => reply.release(assignmentAnswer()));
  await app.tick();
  expect(app.view.find(assignment)).toBeNull();
  expect(app.view.find(ROW)).toBe(row);
  expect(world.applications).toHaveLength(1);
});

it('keeps a lost change visible with Retry disabled during its retry', async () => {
  const world = new BoardEditServer('unreached');
  const app = await open(world);
  await submit(app, 'estimate');
  expect(app.view.find(edit)?.textContent).toContain('may already have been applied');
  const reply = deferredAnswer();
  world.deferWrite = reply.promise;
  await retry(app);
  expect(app.view.find(edit + ' button:disabled')).not.toBeNull();
  await app.act(() => reply.release(json({ recordId: TASK, revision: 5, detail: {} })));
  await app.tick();
  expect(app.view.find(edit)).toBeNull();
  expect(world.writes[1]).toEqual(world.writes[0]);
});

it('keeps an uncertain assignment visible with Retry disabled during its retry', async () => {
  const world = assignmentWorld('unreached');
  const app = await assignmentApp(world, undefined, 'board');
  onTestFinished(() => app.view.unmount());
  await chooseAssignment(app, 'board', PERSON);
  expect(app.view.find(assignment)?.textContent).toContain('outcome unknown');
  const reply = deferredAnswer();
  world.delayWrite(reply.promise);
  await retryAssignment(app);
  expect(app.view.find(assignment + ' button:disabled')?.textContent).toContain('Assigning');
  await app.act(() => reply.release(assignmentAnswer()));
  await app.tick();
  expect(app.view.find(assignment)).toBeNull();
  expect(world.writes[1]).toEqual(world.writes[0]);
});
