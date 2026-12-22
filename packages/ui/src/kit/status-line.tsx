// SPDX-License-Identifier: AGPL-3.0-only
import type { ReactElement } from 'react';

export type MarkTone = 'ok' | 'warn' | 'bad' | 'info' | 'idle';

/** DS-PRIM-14: a 2 by 11 rule before a label, or a timeline node. */
export interface StatusLineProps {
  readonly tone: MarkTone;
  readonly node?: boolean | undefined;
}

export function StatusLine(props: StatusLineProps): ReactElement {
  return (
    <span
      className={`${props.node === true ? 'snode' : 'sline'} is-${props.tone}`}
      aria-hidden="true"
    />
  );
}
