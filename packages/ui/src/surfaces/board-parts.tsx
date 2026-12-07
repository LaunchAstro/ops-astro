// SPDX-License-Identifier: AGPL-3.0-only
//
// Small parts of the board's table: a status group's heading, which folds its
// group when the page lets it (the Tasks list's status groups), and a cell's
// words kept to one line, cut off, the whole of them on hover.

import type { ReactElement } from 'react';
import { Icon } from '../primitives/Icon.tsx';

/** A group's heading: plain words, or with `onToggle` a button that folds the group to its count. */
export function GroupHeading(props: {
  readonly group: string;
  readonly count: number;
  readonly reason: string | null;
  readonly folded: boolean;
  readonly onToggle: ((group: string) => void) | undefined;
}): ReactElement {
  const { group, reason, folded, onToggle } = props;
  const heading = (
    <span className="cbd__grpb">
      {group}
      {reason === null ? null : <span className="cbd__grpr">{reason}</span>}
      {folded ? <span className="cbd__grpn">{props.count}</span> : null}
    </span>
  );
  if (onToggle === undefined) return heading;
  return (
    <button
      className="cbd__grpt"
      type="button"
      data-group-toggle
      aria-expanded={!folded}
      aria-label={`${folded ? 'Expand' : 'Collapse'} ${group}`}
      onClick={() => {
        onToggle(group);
      }}
    >
      <Icon name={folded ? 'angle-small-right' : 'angle-small-down'} size="xs" />
      {heading}
    </button>
  );
}

/** A cell's words on one line, cut off like the other columns, the whole of them on hover. */
export function Clipped(props: { readonly words: string }): ReactElement {
  return (
    <span className="cbd__clip" title={props.words}>
      {props.words}
    </span>
  );
}
