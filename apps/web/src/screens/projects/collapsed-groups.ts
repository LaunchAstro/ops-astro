// SPDX-License-Identifier: AGPL-3.0-only
//
// Which status groups on the Tasks list a person has folded. Kept in the
// tab's storage (`sessionStorage`, the app's rule for what the page keeps),
// under the board's grant key, so a reload brings the same groups back folded
// and another business or person in the tab starts from the defaults. Until
// the person chooses, Complete starts folded (owner, 7 December 2026); once
// they open it, that choice is kept like any other.

import { useState } from 'react';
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

export function useCollapsedGroups(
  grantKey: string,
  storage: StorageLike | null = tabStorage(),
): CollapsedGroups {
  const slot = jsonSlot(storage, keyOf(grantKey), isGroups);
  // The choice as read for this grant: another grant reads its own.
  const [held, setHeld] = useState(() => ({ grantKey, groups: slot.read() ?? FOLDED_AT_FIRST }));
  const collapsed = held.grantKey === grantKey ? held.groups : (slot.read() ?? FOLDED_AT_FIRST);
  return {
    collapsed,
    toggle: (group) => {
      const next = collapsed.includes(group)
        ? collapsed.filter((each) => each !== group)
        : [...collapsed, group];
      slot.write([...next]);
      setHeld({ grantKey, groups: next });
    },
  };
}
