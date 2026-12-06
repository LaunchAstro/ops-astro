// SPDX-License-Identifier: AGPL-3.0-only
//
// One labelled field of the new-task draft. Every draft control draws its
// label through this, so the draft's fields keep one markup.

import type { ReactElement, ReactNode } from 'react';

export function DraftField(props: {
  readonly id: string;
  readonly label: string;
  readonly children: ReactNode;
}): ReactElement {
  return (
    <div className="field">
      <label className="tf__k" htmlFor={props.id}>
        {props.label}
      </label>
      {props.children}
    </div>
  );
}
