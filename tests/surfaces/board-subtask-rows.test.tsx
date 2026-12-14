// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
//
// The Tasks list draws only top-level tasks as rows. A task with subtasks
// shows the check-list glyph right of its name, then an arrow; the arrow
// opens its subtasks as indented rows under it and folds them again, folded
// by default. A subtask row keeps the row's own controls and opens like any
// task. A search that matches only a subtask shows it under its parent, the
// parent opened, so nothing becomes unfindable.

import { act } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ProjectsBoard } from '../../packages/ui/src/surfaces/ProjectsBoard.tsx';
import type { ProjectRow } from '../../packages/ui/src/board/projects.ts';
import { mount, type Mounted } from './mount.tsx';

const NOW = new Date(2026, 11, 14, 10, 0);

const row = (id: string, name: string, over: Partial<ProjectRow> = {}): ProjectRow => ({
  id,
  key: `T-${id}`,
  name,
  rank: { number: null, calc: 'not ranked: missing ease' },
  starred: false,
  client: null,
  assignee: null,
  due: null,
  completed: false,
  stage: null,
  status: 'Active',
  statusPosition: 2000,
  waitReason: null,
  category: null,
  awaitingDecision: false,
  estimate: null,
  actual: null,
  comments: { client: 0, mentions: 0, latest: null },
  ...over,
});

const ROWS: readonly ProjectRow[] = [
  row('7', 'Agency Astro Google Ads'),
  row('8', 'Keyword research', { parent: '7' }),
  row('9', 'Ad copy', { parent: '7', status: 'To do', statusPosition: 1000 }),
  row('10', 'Headlines', { parent: '9' }),
  row('20', 'Unrelated task'),
];

let mounted: Mounted | undefined;
afterEach(async () => {
  await mounted?.unmount();
  mounted = undefined;
});

interface Calls {
  readonly opens: string[];
  readonly subtasks: string[];
  readonly bins: string[];
  readonly ticks: string[];
  readonly timers: string[];
}

const open = async (
  props: Partial<Parameters<typeof ProjectsBoard>[0]> = {},
): Promise<{ board: Mounted; calls: Calls }> => {
  const calls: Calls = { opens: [], subtasks: [], bins: [], ticks: [], timers: [] };
  mounted = await mount(
    <ProjectsBoard
      rows={ROWS}
      withheld={0}
      stages={[]}
      href={(each) => `/tasks/${each.key}`}
      now={NOW}
      width={1400}
      viewport={1480}
      actions={{
        onTick: (each) => {
          calls.ticks.push(each.id);
        },
        onOpen: (each) => {
          calls.opens.push(each.id);
        },
        onAddSubtask: (each) => {
          calls.subtasks.push(each.id);
        },
        onDelete: (each) => {
          calls.bins.push(each.id);
        },
        onStartTimer: (each) => {
          calls.timers.push(each.id);
        },
      }}
      {...props}
    />,
  );
  return { board: mounted, calls };
};

const drawn = (board: Mounted): string[] =>
  [...board.host.querySelectorAll<HTMLElement>('tr[data-row]')].map(
    (each) => each.dataset['row'] ?? '',
  );
const toggle = (id: string) => `tr[data-row="${id}"] [data-subtasks-toggle]`;

describe('the Tasks list draws subtasks under their parent', () => {
  it('draws only top-level tasks as rows, folded, with the check-list mark and an arrow on a parent', async () => {
    const { board } = await open();
    expect(drawn(board).toSorted()).toStrictEqual(['20', '7']);
    const parent = board.host.querySelector('tr[data-row="7"] .cbd__name');
    expect(parent?.querySelector('.cbd__subs')?.getAttribute('aria-label')).toBe('Has 2 subtasks');
    const arrow = board.host.querySelector(toggle('7'));
    expect(arrow?.getAttribute('aria-expanded')).toBe('false');
    expect(arrow?.getAttribute('aria-label')).toBe('Show the subtasks of Agency Astro Google Ads');
    // The mark sits right of the name, the arrow right of the mark.
    const order = [...(parent?.children ?? [])].map((each) => each.className);
    const name = order.findIndex((each) => each.includes('cbd__nm'));
    expect(order.indexOf('cbd__subs')).toBe(name + 1);
    expect(order[name + 2]).toContain('cbd__fold');
    expect(board.host.querySelector('tr[data-row="20"] .cbd__subs')).toBeNull();
    expect(board.host.querySelector(toggle('20'))).toBeNull();
  });

  it('the All tasks chip counts tasks, not their subtasks', async () => {
    const { board } = await open({ viewer: 'someone' });
    expect(board.host.querySelector('button[aria-label="All tasks"]')?.textContent).toBe(
      'All tasks2',
    );
  });

  it('the arrow opens the subtasks as indented rows under the parent, and folds them again', async () => {
    const { board } = await open();
    await board.click(toggle('7'));
    const rows = drawn(board);
    expect(rows.slice(rows.indexOf('7'), rows.indexOf('7') + 3)).toStrictEqual(['7', '8', '9']);
    expect(board.host.querySelector(toggle('7'))?.getAttribute('aria-expanded')).toBe('true');
    // Same columns, one level in; drawn under the parent's group, whatever their own status.
    const child = board.host.querySelector<HTMLElement>('tr[data-row="9"]');
    expect(child?.querySelectorAll('td')).toHaveLength(
      board.host.querySelectorAll('tr[data-row="7"] td').length,
    );
    expect(child?.querySelector<HTMLElement>('.cbd__name')?.dataset['depth']).toBe('1');
    // A subtask with its own subtasks opens one level further in.
    await board.click(toggle('9'));
    expect(
      board.host.querySelector<HTMLElement>('tr[data-row="10"] .cbd__name')?.dataset['depth'],
    ).toBe('2');
    await board.click(toggle('7'));
    expect(drawn(board).toSorted()).toStrictEqual(['20', '7']);
  });
});

describe('a subtask row and a search hit on one', () => {
  it('a subtask row keeps play, add subtask and the bin, and opens like any task', async () => {
    vi.useFakeTimers();
    try {
      const { board, calls } = await open();
      await board.click(toggle('7'));
      const box = board.host.querySelector('tr[data-row="8"] .cbd__routes--pop');
      expect(box?.querySelector('[data-route="timer"]')).not.toBeNull();
      expect(box?.querySelector('[data-route="subtask"]')).not.toBeNull();
      expect(box?.querySelector('[data-route="bin"]')).not.toBeNull();
      await board.click('tr[data-row="8"] [data-route="timer"]');
      await board.click('tr[data-row="8"] [data-route="subtask"]');
      await board.click('tr[data-row="8"] [data-route="bin"]');
      await board.click('tr[data-row="8"] input.cbd__tick');
      await act(async () => {
        board.host
          .querySelector('tr[data-row="8"] a.cbd__nm')
          ?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
        await vi.advanceTimersByTimeAsync(600);
      });
      expect(calls).toStrictEqual({
        opens: ['8'],
        subtasks: ['8'],
        bins: ['8'],
        ticks: ['8'],
        timers: ['8'],
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it('a search that matches only a subtask shows it under its opened parent', async () => {
    const { board } = await open({ address: 'q=Headlines' });
    expect(drawn(board)).toStrictEqual(['7', '9', '10']);
    expect(board.host.querySelector(toggle('7'))?.getAttribute('aria-expanded')).toBe('true');
    expect(board.host.querySelector(toggle('9'))?.getAttribute('aria-expanded')).toBe('true');
    // The parent can still be folded by hand.
    await board.click(toggle('7'));
    expect(drawn(board)).toStrictEqual(['7']);
  });
});

describe('a parent served as context', () => {
  it('a parent served only as context for a matched subtask is no match itself', async () => {
    const rows = [
      row('7', 'Agency Astro Google Ads', { context: true }),
      row('8', 'Keyword research', { parent: '7' }),
    ];
    const { board } = await open({ rows });
    expect(drawn(board)).toStrictEqual(['7', '8']);
    expect(board.host.querySelector(toggle('7'))?.getAttribute('aria-expanded')).toBe('true');
  });
});
