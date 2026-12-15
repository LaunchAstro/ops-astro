// SPDX-License-Identifier: AGPL-3.0-only
//
// Settings ▸ Access in four levels: No access, View, Edit and Full access.
// A level is only a name the screen gives to a set of the grants the server
// already has; the grants, commands and checks are unchanged. Each catalogue
// action falls in a band: `read` and `comment` are View, `write` is Edit, and
// everything else (`assign`, `share`, `decide`, `manage`, and any action the
// catalogue gains later) is Full access. The levels are cumulative: View is
// the View-band actions, Edit adds the Edit band, Full access is every action.
// A permission offers a level only when it adds something to the level below,
// so each offered level is a different, non-empty set. What a person holds
// that equals no offered level is Custom: shown as such, never rounded.

import type { AccessPermission } from '../../../../../packages/core-wire/src/index.ts';
import { asksStepUp, byLevel, levelsOf, levelWord, permissionName } from './words.ts';

export type Level = 'none' | 'view' | 'edit' | 'full';

/** A level a person holds, or Custom when their actions equal none. */
export type Held = Level | 'custom';

/** The three levels a row may offer, lowest first. */
export const OFFERABLE: readonly Exclude<Level, 'none'>[] = ['view', 'edit', 'full'];

const NAMES: Readonly<Record<Held, string>> = {
  none: 'No access',
  view: 'View',
  edit: 'Edit',
  full: 'Full access',
  custom: 'Custom',
};

/** A level's plain name: "View", "Full access", "Custom". */
export const levelName = (level: Held): string => NAMES[level];

const BAND: Readonly<Record<string, Level>> = { read: 'view', comment: 'view', write: 'edit' };
const bandOf = (action: string): Level => BAND[action] ?? 'full';

/** The levels a permission offers, each with every action it gives, lowest first. */
export function offered(collection: string): ReadonlyMap<Level, readonly string[]> {
  const actions = levelsOf(collection);
  const levels = new Map<Level, readonly string[]>();
  let below = 0;
  for (const level of OFFERABLE) {
    const upTo = new Set<Level>(OFFERABLE.slice(0, OFFERABLE.indexOf(level) + 1));
    const set = actions.filter((action) => upTo.has(bandOf(action)));
    if (set.length > below) levels.set(level, set);
    below = Math.max(below, set.length);
  }
  return levels;
}

/** The offered levels of a permission whose set holds a money step-up key. */
export const moneyLevels = (collection: string): readonly Level[] =>
  [...offered(collection)]
    .filter(([, actions]) => actions.some((action) => asksStepUp(`${collection}:${action}`)))
    .map(([level]) => level);

/** The level a set of held actions equals for a permission: none, an offered level, or Custom. */
export function levelOf(collection: string, held: readonly string[]): Held {
  const set = new Set(held);
  if (set.size === 0) return 'none';
  for (const [level, actions] of offered(collection))
    if (actions.length === set.size && actions.every((action) => set.has(action))) return level;
  return 'custom';
}

/** One permission's line: its level in words, and its actions in words and codes for Details. */
export interface LevelLine {
  readonly collection: string;
  readonly level: Held;
  /** "Tasks: Edit", "Billing: Custom". */
  readonly words: string;
  /** The actions held, in level words: "Read, Comment, Edit". */
  readonly actions: string;
  readonly codes: readonly string[];
}

/** Keys held in one place as one line per permission, in first-seen order. */
export function levelLines(
  keys: readonly { readonly collection: string; readonly action: string }[],
): readonly LevelLine[] {
  const held = new Map<string, string[]>();
  for (const { collection, action } of keys) {
    const actions = held.get(collection) ?? [];
    if (!actions.includes(action)) held.set(collection, [...actions, action]);
  }
  return [...held].map(([collection, actions]) => {
    const level = levelOf(collection, actions);
    const sorted = byLevel(actions);
    return {
      collection,
      level,
      words: `${permissionName(collection)}: ${levelName(level)}`,
      actions: sorted.map((action) => levelWord(collection, action)).join(', '),
      codes: sorted.map((action) => `${collection}:${action}`),
    };
  });
}

const placeOf = (each: AccessPermission): string => `${each.scope.kind} ${each.scope.id ?? ''}`;

/**
 * A members list summary in levels: "Tasks: Edit · Docs: View · +2 more". A
 * permission held at one level everywhere it is held reads as that level; held
 * at different levels in different places, or at none, it reads as Custom.
 */
export function levelSummary(held: readonly AccessPermission[], shown = 3): string {
  if (held.length === 0) return 'No access';
  const places = new Map<string, AccessPermission[]>();
  for (const each of held) places.set(placeOf(each), [...(places.get(placeOf(each)) ?? []), each]);
  const levels = new Map<string, Set<Held>>();
  for (const keys of places.values())
    for (const line of levelLines(keys))
      levels.set(line.collection, (levels.get(line.collection) ?? new Set()).add(line.level));
  const words = [...levels].map(([collection, at]) => {
    const [only] = at;
    return `${permissionName(collection)}: ${levelName(at.size === 1 && only !== undefined ? only : 'custom')}`;
  });
  const more = words.length - shown;
  return more > 0
    ? [...words.slice(0, shown), `+${String(more)} more`].join(' · ')
    : words.join(' · ');
}
