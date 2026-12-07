// SPDX-License-Identifier: AGPL-3.0-only
//
// One labelled field of the new-task draft. Every draft control draws its
// label through this, so the draft's fields keep one markup: a label and
// control pair in the open panel's grid (`tf__row`), or a whole-width field.

import type { ReactElement, ReactNode } from 'react';

export function DraftField(props: {
  readonly id: string;
  readonly label: string;
  readonly children: ReactNode;
  /** The whole width, under the grid (the description), not a pair in it. */
  readonly wide?: boolean;
}): ReactElement {
  return (
    <div className={props.wide === true ? 'field' : 'tf__row'}>
      <label className="tf__k" htmlFor={props.id}>
        {props.label}
      </label>
      {props.children}
    </div>
  );
}
