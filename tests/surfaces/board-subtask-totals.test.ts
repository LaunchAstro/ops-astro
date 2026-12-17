// SPDX-License-Identifier: AGPL-3.0-only
// The Tasks board's Estimates and Actual on a task with subtasks: the task's
// own time plus every subtask's at every level, each counted once, and the
// burn bar drawn from those totals. A task without subtasks is untouched.

import { describe, expect, it } from 'vitest';
import {
  PROJECT_COLUMNS,
  burnOf,
  shownActual,
  shownEstimate,
  totalNote,
  withSubtaskTotals,
  type ProjectRow,
} from '../../packages/ui/src/board/index.ts';

const row = (id: string, over: Partial<ProjectRow> = {}): ProjectRow => ({
  id,
  key: `TSK-${id}`,
  name: `Task ${id}`,
  rank: { number: null, calc: 'not ranked' },
  starred: false,
  client: null,
  assignee: null,
  due: null,
  completed: false,
  stage: null,
  status: 'To do',
  statusPosition: null,
  waitReason: null,
  category: null,
  awaitingDecision: false,
  estimate: null,
  actual: null,
  comments: { client: 0, mentions: 0, latest: null },
  ...over,
});

const est = (minutes: number) => ({ kind: 'time', minutes }) as const;
const act = (minutes: number) => ({ kind: 'time', minutes }) as const;

const byId = (rows: readonly ProjectRow[], id: string): ProjectRow => {
  const found = rows.find((one) => one.id === id);
  if (found === undefined) throw new Error(`no row ${id}`);
  return found;
};

describe('subtask totals on the Tasks board', () => {
  it('leaves a task with no subtasks exactly as it was', () => {
    const alone = row('a', { estimate: est(240), actual: act(60) });
    const [out] = withSubtaskTotals([alone]);
    expect(out).toBe(alone);
    expect(shownEstimate(alone)).toStrictEqual(est(240));
    expect(shownActual(alone)).toStrictEqual(act(60));
    expect(totalNote(alone)).toBeNull();
  });

  it('adds one level of subtasks to the parent, and each subtask keeps its own figures', () => {
    const rows = withSubtaskTotals([
      row('p', { estimate: est(240), actual: act(30) }),
      row('s1', { parent: 'p', estimate: est(60), actual: act(90) }),
      row('s2', { parent: 'p', estimate: est(120) }),
    ]);
    const parent = byId(rows, 'p');
    expect(parent.rollup).toStrictEqual({ estimate: est(420), actual: act(120), subtasks: 2 });
    expect(parent.estimate).toStrictEqual(est(240));
    expect(shownEstimate(parent)).toStrictEqual(est(420));
    expect(shownActual(parent)).toStrictEqual(act(120));
    expect(totalNote(parent)).toBe('incl. 2 subtasks');
    expect(byId(rows, 's1').rollup).toBeUndefined();
    expect(shownEstimate(byId(rows, 's1'))).toStrictEqual(est(60));
  });
});

describe('subtask totals on the Tasks board: nesting and missing estimates', () => {
  it('counts nested subtasks once in every total above them', () => {
    const rows = withSubtaskTotals([
      row('p', { estimate: est(60) }),
      row('c', { parent: 'p', estimate: est(60), actual: act(10) }),
      row('g', { parent: 'c', estimate: est(30), actual: act(20) }),
    ]);
    expect(byId(rows, 'p').rollup).toStrictEqual({
      estimate: est(150),
      actual: act(30),
      subtasks: 2,
    });
    expect(byId(rows, 'c').rollup).toStrictEqual({
      estimate: est(90),
      actual: act(30),
      subtasks: 1,
    });
    expect(totalNote(byId(rows, 'c'))).toBe('incl. 1 subtask');
    expect(byId(rows, 'g').rollup).toBeUndefined();
  });

  it('treats a missing estimate as nothing, and says none only when no task in the tree has one', () => {
    const some = withSubtaskTotals([
      row('p', { actual: act(15) }),
      row('s1', { parent: 'p', estimate: est(45) }),
      row('s2', { parent: 'p' }),
    ]);
    expect(shownEstimate(byId(some, 'p'))).toStrictEqual(est(45));
    const none = withSubtaskTotals([row('p'), row('s', { parent: 'p' })]);
    expect(shownEstimate(byId(none, 'p'))).toBeNull();
    expect(shownActual(byId(none, 'p'))).toBeNull();
  });
});

describe('subtask totals on the Tasks board: bars, sorting and edges', () => {
  it('draws actual over estimate from the totals', () => {
    const rows = withSubtaskTotals([
      row('p', { estimate: est(60), actual: act(30) }),
      row('s', { parent: 'p', estimate: est(60), actual: act(150) }),
    ]);
    const parent = byId(rows, 'p');
    const burn = burnOf(shownEstimate(parent), shownActual(parent));
    expect(burn.over).toBe(true);
    expect(burn.fill).toBe(1);
    expect(burn.title).toBe('3h of 2h — 1h over');
    const actualSort = PROJECT_COLUMNS.find((column) => column.key === 'actual')?.sortValue;
    expect(actualSort?.(parent)).toBe(1.5);
  });

  it('sorts the Estimates column by the total', () => {
    const rows = withSubtaskTotals([
      row('p', { estimate: est(60) }),
      row('s', { parent: 'p', estimate: est(240) }),
    ]);
    const sortValue = PROJECT_COLUMNS.find((column) => column.key === 'estimate')?.sortValue;
    expect(sortValue?.(byId(rows, 'p'))).toBe(300);
  });

  it('keeps own figures on a context parent, which is not served all its subtasks', () => {
    const context = row('p', { estimate: est(60), context: true });
    const rows = withSubtaskTotals([context, row('s', { parent: 'p', estimate: est(30) })]);
    expect(byId(rows, 'p')).toBe(context);
  });

  it('stops where the data loops, and ignores a parent the board was not served', () => {
    const rows = withSubtaskTotals([
      row('a', { parent: 'b', estimate: est(10) }),
      row('b', { parent: 'a', estimate: est(20) }),
      row('orphan', { parent: 'gone', estimate: est(5) }),
    ]);
    expect(byId(rows, 'a').rollup).toStrictEqual({ estimate: est(30), actual: null, subtasks: 1 });
    expect(byId(rows, 'orphan').rollup).toBeUndefined();
  });
});
