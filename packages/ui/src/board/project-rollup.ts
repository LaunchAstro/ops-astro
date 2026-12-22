// SPDX-License-Identifier: AGPL-3.0-only
//
// A parent row's Estimates and Actual as totals: its own time plus every
// subtask's under it, at every level, so the bar shows where the whole piece
// of work sits against its scope. Pure, and worked out over the rows the
// board was served: a subtask keeps its own figures on its own row, and each
// task's own minutes count once in every total above it. A context parent
// (served only for a matched subtask) is not served all its subtasks, so it
// keeps its own figures rather than a part total.

import type { Actual, Estimate, ProjectRow, Rollup } from './project-row.ts';

const minutesOf = (value: Estimate | Actual | null): number | null =>
  value?.kind === 'time' ? value.minutes : null;

/**
 * The rows with `rollup` set on each that has subtasks among them. A row
 * without subtasks, a context row, and a row whose own figures are tokens
 * come back as they were.
 */
export function withSubtaskTotals(rows: readonly ProjectRow[]): readonly ProjectRow[] {
  const ids = new Set(rows.map((row) => row.id));
  const children = new Map<string, ProjectRow[]>();
  for (const row of rows) {
    const parent = row.parent;
    if (parent === undefined || parent === row.id || !ids.has(parent)) continue;
    children.set(parent, [...(children.get(parent) ?? []), row]);
  }
  return rows.map((row) => {
    if (row.context === true || !children.has(row.id)) return row;
    if (row.estimate?.kind === 'tokens' || row.actual?.kind === 'tokens') return row;
    return { ...row, rollup: rollupOf(row, children) };
  });
}

function rollupOf(row: ProjectRow, children: ReadonlyMap<string, readonly ProjectRow[]>): Rollup {
  let estimated: number | null = minutesOf(row.estimate);
  let spent = minutesOf(row.actual) ?? 0;
  let subtasks = 0;
  // Each task once: a loop in the data stops where it repeats.
  const seen = new Set([row.id]);
  const stack = [...(children.get(row.id) ?? [])];
  for (let next = stack.pop(); next !== undefined; next = stack.pop()) {
    if (seen.has(next.id)) continue;
    seen.add(next.id);
    subtasks += 1;
    const own = minutesOf(next.estimate);
    if (own !== null) estimated = (estimated ?? 0) + own;
    spent += minutesOf(next.actual) ?? 0;
    stack.push(...(children.get(next.id) ?? []));
  }
  return {
    estimate: estimated === null ? null : { kind: 'time', minutes: estimated },
    actual: spent > 0 ? { kind: 'time', minutes: spent } : null,
    subtasks,
  };
}

/** The estimate the row draws and sorts by: the total where it has subtasks. */
export const shownEstimate = (row: ProjectRow): Estimate | null =>
  row.rollup === undefined ? row.estimate : row.rollup.estimate;

/** The actual the row draws and sorts by: the total where it has subtasks. */
export const shownActual = (row: ProjectRow): Actual | null =>
  row.rollup === undefined ? row.actual : row.rollup.actual;

/** What a total's tooltip adds, `incl. 3 subtasks`; null on a row drawing its own figures. */
export function totalNote(row: ProjectRow): string | null {
  const count = row.rollup?.subtasks;
  if (count === undefined) return null;
  return `incl. ${String(count)} ${count === 1 ? 'subtask' : 'subtasks'}`;
}
