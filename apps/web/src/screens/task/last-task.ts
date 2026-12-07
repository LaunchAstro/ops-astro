// SPDX-License-Identifier: AGPL-3.0-only
//
// The last task the person opened in the dock's task panel (#2588), kept in the
// browser per person so the rail's Task tab can bring it back after the panel
// closed, a move between pages or a reload. It is only a pointer: the panel
// reads the task again through the server, which still decides what it shows.

import { useEffect } from 'react';
import type { PanelOpening } from './Panel.tsx';

const LAST = 'ops-astro.task-last.';

/** The last task `person` opened, or null when they have opened none here. */
export function readLast(storage: Storage | null, person: string | null): PanelOpening | null {
  try {
    const held = person === null ? null : (storage?.getItem(`${LAST}${person}`) ?? null);
    const parsed = held === null ? null : (JSON.parse(held) as Partial<PanelOpening>);
    if (typeof parsed?.taskKey !== 'string' || typeof parsed.door !== 'string') return null;
    return { taskKey: parsed.taskKey, door: parsed.door, tab: parsed.tab ?? null };
  } catch {
    return null;
  }
}

function keepLast(storage: Storage | null, person: string | null, at: PanelOpening): void {
  try {
    if (person !== null) storage?.setItem(`${LAST}${person}`, JSON.stringify(at));
  } catch {
    // Storage refused: the Task tab says no task was opened, as for a new person.
  }
}

/** Remove every kept last task but `person`'s own, unread. */
function dropOtherLast(storage: Storage | null, person: string | null): void {
  try {
    if (storage === null) return;
    const keys = Array.from({ length: storage.length }, (_, index) => storage.key(index));
    for (const key of keys) {
      if (key?.startsWith(LAST) === true && key !== `${LAST}${person ?? ''}`)
        storage.removeItem(key);
    }
  } catch {
    // Storage refused: nothing kept to drop.
  }
}

/** Keeps the open task as the person's last; another person's last goes when the owner changes. */
export function useLastTask(
  storage: Storage | null,
  person: string | null,
  opening: PanelOpening | null,
): void {
  useEffect(() => {
    dropOtherLast(storage, person);
  }, [storage, person]);
  useEffect(() => {
    if (opening !== null) keepLast(storage, person, opening);
  }, [storage, person, opening]);
}
