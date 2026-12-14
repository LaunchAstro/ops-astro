// SPDX-License-Identifier: AGPL-3.0-only
//
// A parent row's mark on the Tasks list (#3292): the check-list glyph right of
// the name, then the arrow that drops its subtasks down as rows under it and
// folds them up again.

import type { ReactElement } from 'react';
import type { ProjectRow } from '../board/projects.ts';
import type { RowPlace } from '../board/nest.ts';
import { Icon } from '../primitives/Icon.tsx';

/**
 * A parent's mark: the check-list glyph, then the arrow that opens its
 * subtasks under it as rows and folds them again.
 */
export function Subtasks(props: {
  readonly row: ProjectRow;
  readonly place: RowPlace;
}): ReactElement {
  const { row, place } = props;
  const count = `${String(place.subtasks)} subtask${place.subtasks === 1 ? '' : 's'}`;
  return (
    <>
      <span className="cbd__subs" role="img" aria-label={`Has ${count}`} title={count}>
        <Icon name="list-check" size="xs" />
      </span>
      <button
        className="btn btn--ghost cbd__fold"
        type="button"
        data-subtasks-toggle
        aria-expanded={place.open}
        aria-label={`${place.open ? 'Hide' : 'Show'} the subtasks of ${row.name}`}
        title={place.open ? 'Hide subtasks' : 'Show subtasks'}
        onClick={(event) => {
          event.preventDefault();
          place.onToggle();
        }}
      >
        <Icon name={place.open ? 'angle-small-down' : 'angle-small-right'} size="xs" />
      </button>
    </>
  );
}
