// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
import { act } from 'react';
import { expect, it, vi } from 'vitest';
import { keepDraft, emptyDraft } from '../../apps/web/src/screens/task/task-draft.ts';
import { PERSON } from './projects-draft-app-support.tsx';
import {
  boardDoorApp,
  panelOf,
  commands,
  boardA,
  KEY,
  ID,
  PAGE_DOOR,
  PANEL_DOOR,
  tick,
} from './p12-board-door-support.tsx';

/**
 * The tasks read: the task page's own, then the opened project's, for the
 * client its doors file; never a lookup of the target.
 */
const taskReads = (sent: readonly { path: string; body: Readonly<Record<string, unknown>> }[]) =>
  sent.filter((one) => one.path === '/task/read').map((one) => one.body['recordId']);

it.each([
  { board: { readable: true as const, id: boardA, title: 'Current board' }, value: boardA },
  { board: null, value: 'none' },
])('direct task crumb encodes owning destination $value and target', async ({ board, value }) => {
  const app = await boardDoorApp(board);
  expect(app.view.find(PAGE_DOOR)?.getAttribute('href')).toBe(
    `/tasks/?board=${value}&target=${KEY}`,
  );
  expect(commands(app.sent)).toEqual([]);
});
it('withheld task crumb shows no board and publishes no hidden destination', async () => {
  const app = await boardDoorApp({ readable: false });
  expect(app.view.find(PAGE_DOOR)).toBeNull();
  expect(app.view.find('[data-crumb="board"]')).toBeNull();
  expect(app.view.host.innerHTML).not.toContain(boardA);
});
// 50bf (Nathan): the dock task panel's head is + then the briefcase, which
// opens the task's full page; the board door and the checklist door are gone
// (the rail's Tasks is the board, the Task tab already draws the checklist).
it('panel head holds New task then the briefcase to the full task page, and no board door', async () => {
  const app = await boardDoorApp();
  await panelOf(app);
  expect(app.view.find(PANEL_DOOR)).toBeNull();
  const acts = app.view.find('.dpanel__acts');
  const doors = [...(acts?.querySelectorAll('[data-panel-head="new"], [data-act="door"]') ?? [])];
  expect(doors.map((one) => one.getAttribute('aria-label'))).toStrictEqual([
    'New task',
    'Open the full task page',
  ]);
  expect(app.view.find('[data-act="door"]')?.getAttribute('href')).toBe(`/task/${KEY}`);
  expect(app.view.find('[data-act="door"] svg')?.outerHTML).toContain('lucide-briefcase');
  expect(commands(app.sent)).toEqual([]);
});
it('panel withholds the board door without publishing any hidden destination', async () => {
  const app = await boardDoorApp({ readable: false });
  await panelOf(app);
  expect(app.view.find(PANEL_DOOR)).toBeNull();
  expect(app.view.find('[data-task-panel]')?.textContent).not.toContain('board you cannot open');
  expect(app.view.host.innerHTML).not.toContain(boardA);
});
it('a current refused task read removes its old board crumb and panel door', async () => {
  const app = await boardDoorApp();
  await panelOf(app);
  app.state.taskDenied = true;
  await app.reread();
  expect(app.view.find(PAGE_DOOR)).toBeNull();
  expect(app.view.find(PANEL_DOOR)).toBeNull();
  expect(app.view.text()).not.toContain('Current board');
});
it('a new permitted task answer replaces the board destination', async () => {
  const app = await boardDoorApp();
  app.state.board = null;
  await app.reread();
  expect(app.view.find(PAGE_DOOR)?.getAttribute('href')).toBe(`/tasks/?board=none&target=${KEY}`);
});
it('revoked destination authority never falls back to an aggregate or target lookup', async () => {
  const app = await boardDoorApp();
  app.state.boardDenied = true;
  await app.view.click(PAGE_DOOR);
  await tick();
  expect(app.view.all('[data-row]')).toHaveLength(0);
  expect(app.view.text()).not.toContain('Admitted target');
  expect(
    app.sent
      .filter((one) => one.path === '/task/board')
      .every((one) => one.body['board'] === boardA),
  ).toBe(true);
  expect(taskReads(app.sent)).toStrictEqual([KEY, boardA]);
});
it('a late admitted destination row is focused only after its read arrives', async () => {
  const app = await boardDoorApp();
  app.state.held = true;
  await app.view.click(PAGE_DOOR);
  expect(app.view.all('[data-row]')).toHaveLength(0);
  await app.release();
  expect(document.activeElement).toBe(app.view.find(`[data-row="${ID}"] a.cbd__nm`));
});
it('an absent target performs no extra task lookup or wider board read', async () => {
  const app = await boardDoorApp();
  app.state.targetAbsent = true;
  await app.view.click(PAGE_DOOR);
  await tick();
  expect(app.view.all('[data-row]')).toHaveLength(0);
  expect(taskReads(app.sent)).toStrictEqual([KEY, boardA]);
  expect(
    app.sent
      .filter((one) => one.path === '/task/board')
      .every((one) => one.body['board'] === boardA),
  ).toBe(true);
});
it('board navigation preserves an existing kept draft and canonical copy address', async () => {
  const app = await boardDoorApp();
  keepDraft(app.storage, PERSON, { ...emptyDraft(null), title: 'Kept draft' });
  const write = vi.fn(async () => {});
  const old = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText: write },
  });
  try {
    await app.view.click('[data-copy="address"]');
    expect(write).toHaveBeenCalledWith(`${window.location.origin}/task/${KEY}`);
    await panelOf(app);
    await app.view.click('[data-panel-head="new"]');
    await act(async () => {
      await Promise.resolve();
    });
    expect(app.view.host.querySelector<HTMLInputElement>('#panel-draft-name')?.value).toBe(
      'Kept draft',
    );
    expect(commands(app.sent)).toEqual([]);
  } finally {
    if (old === undefined) Reflect.deleteProperty(navigator, 'clipboard');
    else Object.defineProperty(navigator, 'clipboard', old);
  }
});
