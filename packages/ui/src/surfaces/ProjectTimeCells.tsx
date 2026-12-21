// SPDX-License-Identifier: AGPL-3.0-only
//
// The Projects board's Estimates and Actual cells: a task with subtasks shows
// its own figures plus every subtask's (`board/project-rollup.ts`), and the
// burn bar draws the total actual against the total estimate.

import type { ReactNode } from 'react';
import { burnOf, estimateWords, timeWords, type ProjectRow } from '../board/projects.ts';
import { shownActual, shownEstimate, totalNote } from '../board/project-rollup.ts';

const dash = (): ReactNode => <span className="cbd__dim">—</span>;

/** A total's tooltip: what it includes, and the task's own figure beside it. */
function totalTitle(row: ProjectRow, total: string): string | undefined {
  const note = totalNote(row);
  if (note === null) return undefined;
  const own = row.estimate?.kind === 'time' ? timeWords(row.estimate.minutes) : 'not set';
  return `${total} ${note} · this task ${own}`;
}

export function Estimate(props: { readonly row: ProjectRow }): ReactNode {
  const estimate = shownEstimate(props.row);
  const words = estimateWords(estimate);
  if (estimate === null) return dash();
  if (!words.tokens) {
    const title = totalTitle(props.row, words.text);
    return title === undefined ? (
      <span className="cbd__est">{words.text}</span>
    ) : (
      <span className="cbd__est" title={title} data-total>
        {words.text}
      </span>
    );
  }
  return (
    <span className="cbd__tok" title={words.title}>
      {words.text}
      <span className="cbd__tokk">tokens</span>
    </span>
  );
}

export function Actual(props: { readonly row: ProjectRow }): ReactNode {
  const actual = shownActual(props.row);
  const burn = burnOf(shownEstimate(props.row), actual);
  if (actual === null) return dash();
  const note = totalNote(props.row);
  const title = note === null ? burn.title : `${burn.title} · ${note}`;
  if (burn.fill === null) {
    return (
      <span className="brn" title={title}>
        <span className="brn__fig">{burn.figure}</span>
      </span>
    );
  }
  return (
    <span className={burn.over ? 'brn is-over' : 'brn'} title={title}>
      <span className="brn__bar" aria-hidden="true">
        <span className="brn__fill" style={{ width: `${String(Math.round(burn.fill * 100))}%` }} />
      </span>
      {burn.figure === null ? null : <span className="brn__fig">{burn.figure}</span>}
    </span>
  );
}
