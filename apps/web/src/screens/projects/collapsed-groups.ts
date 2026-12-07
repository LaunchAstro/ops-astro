// SPDX-License-Identifier: AGPL-3.0-only
//
// Which status groups on the Tasks list a person has folded. Kept in the
// tab's storage (`sessionStorage`, the app's rule for what the page keeps),
// under the board's grant key, so a reload brings the same groups back folded
// and another business or person in the tab starts from the defaults. Until
// the person chooses, Complete starts folded (owner, 7 December 2026); once
// they open it, that choice is kept like any other.
//
// **One choice however many views.** The page and the dock can both draw
// Tasks under one sign-in: a fold is applied to the set as stored, never to a
// view's older copy, and every view of the same key follows it.

import { useEffect, useState } from 'react';
import { jsonSlot, tabStorage, type StorageLike } from '../../session/token.ts';

/** Folded before the person has chosen anything. */
export const FOLDED_AT_FIRST: readonly string[] = ['Complete'];

const isGroups = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((each) => typeof each === 'string');

const keyOf = (grantKey: string): string => `ops-astro.tasks-groups.${grantKey}`;

export interface CollapsedGroups {
  readonly collapsed: readonly string[];
  readonly toggle: (group: string) => void;
}

/** The views drawing each key's folded set, told when one of them changes it. */
const views = new Map<string, Set<(groups: readonly string[]) => void>>();

export function useCollapsedGroups(
  grantKey: string,
  storage: StorageLike | null = tabStorage(),
): CollapsedGroups {
  const slot = jsonSlot(storage, keyOf(grantKey), isGroups);
  // The choice as read for this grant: another grant reads its own.
  const [held, setHeld] = useState(() => ({ grantKey, groups: slot.read() ?? FOLDED_AT_FIRST }));
  const collapsed = held.grantKey === grantKey ? held.groups : (slot.read() ?? FOLDED_AT_FIRST);
  const key = keyOf(grantKey);
  useEffect(() => {
    const follow = (groups: readonly string[]): void => setHeld({ grantKey, groups });
    const set = views.get(key) ?? new Set();
    views.set(key, set.add(follow));
    return () => {
      set.delete(follow);
      if (set.size === 0) views.delete(key);
    };
  }, [key]);
  return {
    collapsed,
    toggle: (group) => {
      // What the person pressed, applied to the set as stored now.
      const fold = !collapsed.includes(group);
      const stored = slot.read() ?? collapsed;
      const next = fold
        ? [...stored.filter((each) => each !== group), group]
        : stored.filter((each) => each !== group);
      slot.write([...next]);
      setHeld({ grantKey, groups: next });
      for (const follow of views.get(key) ?? []) follow(next);
    },
  };
}
