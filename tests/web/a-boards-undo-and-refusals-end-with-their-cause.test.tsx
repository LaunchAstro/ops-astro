// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
//
// What the Tasks board says about a change ends with that change (#3798). A
// deletion undone on the Deleted tab takes the board's Undo for it, and only
// that one. An assignment's lost answer is said until its retry is answered,
// and never stands in front of another change's refusal.

import { act } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { OperationsClient } from '../../apps/web/src/operations/client.ts';
import { Projects } from '../../apps/web/src/screens/Projects.tsx';
import {
  assignmentApp,
  assignmentWorld,
  chooseAssignment,
  PERSON,
  retryAssignment,
  TASK,
} from './p05-assignment-recovery-support.tsx';
import { json, mount, unmountAll } from './perspective-support.tsx';
import { tick } from './task-page-stub.tsx';

afterEach(unmountAll);

const ONE = '11111111-1111-4111-8111-111111111111';
const TWO = '22222222-2222-4222-8222-222222222222';
const boardTask = (id: string, key: string) => ({
  id,
  key,
  title: `Task ${key}`,
  state: { id: 's-1', key: 'active', label: 'Active', machineCategory: 'started' },
  assignee: null,
  agent: null,
  due: null,
  priority: null,
  completedAt: null,
  revision: 7,
  rank: { number: null, score: null, calc: 'not ranked: missing ease' },
  stage: null,
  clientSet: false,
  actualMinutes: 0,
  estimateMinutes: null,
  pageLink: null,
  statePosition: 1,
  waitReason: null,
  awaitingDecision: false,
});
const BOARD = {
  ok: true,
  tasks: [boardTask(ONE, 'TSK-1'), boardTask(TWO, 'TSK-2')],
  changedAt: null,
  viewer: null,
  withheld: 0,
};
const binned = (id: string) => ({
  batchId: `batch-${id}`,
  taskId: id,
  key: 'T',
  title: `Binned ${id}`,
  deletedAt: '2026-12-24T01:00:00.000Z',
  deletedBy: 'Ada',
});

/** The Tasks page over two tasks, each deleted under a batch named for it. */
async function tasksPage() {
  let bin: string[] = [];
  const fetch: typeof globalThis.fetch = async (url, init) => {
    const at = String(url);
    const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, string>;
    await Promise.resolve();
    if (at.includes('/live')) return new Response(null, { status: 503 });
    if (at.endsWith('/session/capabilities')) return new Response(null, { status: 503 });
    if (at.endsWith('/person/list')) return json({ ok: true, persons: [] });
    if (at.endsWith('/client/list')) return json({ ok: true, clients: [] });
    if (at.endsWith('/task/bin'))
      return json({ ok: true, bin: bin.map((id) => binned(id)), more: false });
    if (at.endsWith('/task/board')) return json(BOARD);
    if (at.endsWith('/task/delete')) {
      const id = body['recordId'] ?? '';
      bin = [...bin, id];
      return json({
        ok: true,
        recordId: id,
        revision: 8,
        detail: { batchId: `batch-${id}`, deleted: 1 },
      });
    }
    if (at.endsWith('/task/restore')) {
      bin = bin.filter((id) => `batch-${id}` !== body['batchId']);
      return json({ ok: true, recordId: null, revision: null, detail: { restored: 1 } });
    }
    return json({ ok: true });
  };
  const client = new OperationsClient({ origin: '', businessKey: 'alpha', signedIn: true, fetch });
  const view = await mount(<Projects navigate={() => {}} client={client} grantKey="alpha:ada" />);
  await tick();
  const remove = async (id: string): Promise<void> => {
    await view.click(`tbody tr[data-row="${id}"] [data-route="bin"]`);
    await act(() => document.querySelector<HTMLElement>('[data-confirm-delete]')?.click());
    await tick();
  };
  const restore = async (id: string): Promise<void> => {
    await view.click('#projects-tab-deleted');
    await tick();
    const row = view.find(`[data-bin-task="${id}"]`)?.closest('tr');
    await act(() => row?.querySelector<HTMLElement>('[data-act="restore"] button')?.click());
    await tick();
    await view.click('#projects-tab-board');
    await tick();
  };
  return { view, remove, restore, receipt: () => view.find('[data-row-bin-receipt]') };
}

describe('the board’s Undo for a deletion', () => {
  it('goes once that deletion is restored on the Deleted tab', async () => {
    const { remove, restore, receipt } = await tasksPage();
    await remove(ONE);
    expect(receipt()).not.toBeNull();
    await restore(ONE);
    expect(receipt()).toBeNull();
  });

  it('stays when an older deletion is the one restored', async () => {
    const { remove, restore, receipt } = await tasksPage();
    await remove(ONE);
    await remove(TWO);
    await restore(ONE);
    expect(receipt()).not.toBeNull();
  });
});

const refusals = (app: Awaited<ReturnType<typeof assignmentApp>>): readonly string[] =>
  app.view.all('[data-board-refusal]').map((line) => line.textContent ?? '');

describe('an assignment whose answer was lost', () => {
  it('is said until its retry lands', async () => {
    const app = await assignmentApp(assignmentWorld(), undefined, 'board');
    await chooseAssignment(app, 'board', PERSON);
    expect(refusals(app)).toEqual([expect.stringContaining('may not have been stored')]);
    await retryAssignment(app);
    expect(refusals(app)).toEqual([]);
  });

  it('does not hide the refusal of another change', async () => {
    const world = assignmentWorld();
    const { fetch } = world;
    world.fetch = async (input, init) =>
      String(input).endsWith('/task/complete')
        ? await Promise.resolve(
            json({ refused: true, code: 'TRANSITION_NOT_PERMITTED', names: [], fixes: [] }, 409),
          )
        : await fetch(input, init);
    const app = await assignmentApp(world, undefined, 'board');
    await chooseAssignment(app, 'board', PERSON);
    await app.view.click(`tr[data-row="${TASK}"] input.cbd__tick`);
    await app.tick();
    expect(refusals(app)).toContainEqual(expect.stringContaining('TRANSITION_NOT_PERMITTED'));
  });
});
