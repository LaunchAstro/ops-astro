// SPDX-License-Identifier: AGPL-3.0-only
import { Icon } from '@launchastro/ui';
import type { ReactElement } from 'react';
import type { TaskTimeView } from '../../../../../packages/core-wire/src/index.ts';
import { LATEST_TIME_ENTRIES, minutesText, burnOf } from './time-format.ts';

type TimeTotals = NonNullable<TaskTimeView['rollup']>;

export function Totals({ actualMinutes, estimateMinutes }: TimeTotals): ReactElement {
  const burn = burnOf(actualMinutes, estimateMinutes);
  return (
    <>
      <span className="sb__meta" data-time-total>
        {minutesText(actualMinutes)}
        {estimateMinutes === null ? ' logged' : ` of ${minutesText(estimateMinutes)}`}
      </span>
      {burn === null ? null : (
        <div className="sb__burn" data-time-burn data-danger={burn.danger} aria-hidden="true">
          <span style={{ width: `${String(burn.percent)}%` }} />
        </div>
      )}
    </>
  );
}

/** The latest three, then every entry on request (CS-4.31); nothing to fold at three or fewer. */
export function Fold(props: {
  readonly count: number;
  readonly open: boolean;
  readonly onOpen: (value: boolean) => void;
}): ReactElement | null {
  if (props.count <= LATEST_TIME_ENTRIES) return null;
  return (
    <button
      type="button"
      className="btn btn--ghost"
      data-time-fold
      aria-expanded={props.open}
      onClick={() => props.onOpen(!props.open)}
    >
      {props.open ? 'Show latest three' : `Show all (${String(props.count)})`}
    </button>
  );
}

export function CompactTotals(
  props: TimeTotals & {
    readonly open: boolean;
    readonly onOpen: (open: boolean) => void;
  },
): ReactElement {
  return (
    <div className="dchat__sum">
      <Totals actualMinutes={props.actualMinutes} estimateMinutes={props.estimateMinutes} />
      <button
        className="ibtn"
        type="button"
        aria-label="Time entries"
        aria-expanded={props.open}
        onClick={() => props.onOpen(!props.open)}
      >
        <Icon name="more" size="sm" />
      </button>
    </div>
  );
}
