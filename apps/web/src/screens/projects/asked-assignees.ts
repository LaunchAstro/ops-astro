// SPDX-License-Identifier: AGPL-3.0-only
//
// The people a Projects board's view filters by (#1113). A board offers an
// assignee filter for each person its rows name, so a board drawn afresh after
// a refusal, with nobody's row but Ana's, would drop Ben's filter and show
// Ana's task. The person is named from the reader's own `person.list`, as a
// client filter's client is from `client.list` (`client-names.ts`). A person
// that list does not hold stays unknown and is dropped with the address's
// other unknowns; a list that could not be read holds the filter unnamed. The
// view is the one the board shows now, which is what a fresh board opens on.

import { useMemo, useRef } from 'react';
import type { BoardTask, PersonListResult } from '../../../../../packages/core-wire/src/index.ts';
import type { ReadState } from '../../data/authorised-read.ts';

export interface AskedAssignee {
  readonly id: string;
  readonly name: string;
}

const UNNAMED = 'Someone not listed';

/** The people a view's filters name (`assignee:<person id>`). */
function askedIn(view: string): readonly string[] {
  return [...new Set((new URLSearchParams(view).get('f') ?? '').split(','))].flatMap((id) =>
    id.startsWith('assignee:') ? [id.slice('assignee:'.length)] : [],
  );
}

interface Admitted {
  readonly tasks: readonly BoardTask[];
  readonly viewer: string | null;
  /** A refusal forgets every name learned before it. */
  readonly denied: boolean;
}

/**
 * The people the view asks for whom no row names; null while one of them waits
 * for the list, so the board is not drawn without the filter first.
 */
export function useAskedAssignees(
  view: string,
  board: Admitted,
  people: ReadState<PersonListResult>,
): readonly AskedAssignee[] | null {
  const names = useRef(new Map<string, string>());
  const list = people.outcome === 'loading' ? people.previous : people.value;
  if (board.denied || people.outcome === 'denied') names.current.clear();
  if (!board.denied) {
    for (const { assignee } of board.tasks)
      if (assignee !== null) names.current.set(assignee.personId, assignee.name);
    for (const person of list?.persons ?? []) names.current.set(person.personId, person.name);
  }
  const drawn = new Set(board.tasks.map((task) => task.assignee?.personId));
  const missing = askedIn(view).filter((id) => id !== board.viewer && !drawn.has(id));
  const waits = people.outcome === 'loading' && list === null;
  const failed = people.outcome === 'denied' || people.outcome === 'unavailable';
  const found = missing.flatMap((id): readonly (AskedAssignee | null)[] => {
    const name = names.current.get(id) ?? (failed ? UNNAMED : undefined);
    if (name !== undefined) return [{ id, name }];
    return waits ? [null] : [];
  });
  const key = JSON.stringify(found);
  return useMemo(() => {
    const asked = JSON.parse(key) as (AskedAssignee | null)[];
    return asked.includes(null) ? null : (asked as AskedAssignee[]);
  }, [key]);
}
