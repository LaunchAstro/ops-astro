// SPDX-License-Identifier: AGPL-3.0-only
//
// The grant screen's choices: the scope, the clients picked, a level chosen
// per permission and any single actions ticked in Details, and the steps they
// make against what the person holds in the latest read. Each place of the
// scope (the whole business, or each picked client) keeps its own held
// actions, so clients holding different things are never folded together: a
// permission shows its level when every place holds the same set, else
// Custom. Choosing a level gives, at each place, the actions it has that the
// place lacks; a level may be chosen only when no place holds anything outside
// it, so nothing held is taken away here. A tick in Details gives that action
// at each place lacking it.

import { useState } from 'react';
import type { AccessReadResult } from '../../../../../packages/core-wire/src/index.ts';
import type { Scope } from './grant-pickers.tsx';
import type { GrantPlan, GrantStep } from './grant-review.tsx';
import { levelOf, offered, type Held, type Level } from './levels.ts';
import { AREAS, levelsOf } from './words.ts';

type Person = AccessReadResult['team'][number];

export const keyOf = (each: { readonly collection: string; readonly action: string }): string =>
  `${each.collection}:${each.action}`;

/** A set with one item added, or taken out if it was there. */
export function toggled<T>(set: ReadonlySet<T>, item: T): ReadonlySet<T> {
  const next = new Set(set);
  if (next.has(item)) next.delete(item);
  else next.add(item);
  return next;
}

/** Every grantable permission, in area order. */
const COLLECTIONS: readonly string[] = AREAS.flatMap((area) =>
  area.permissions.map((each) => each.collection),
);

/** One place of the scope and the actions of one permission held there. */
export interface Place {
  /** Null for the whole business. */
  readonly clientId: string | null;
  readonly held: readonly string[];
}

/** One permission on the grid: each place's holding, the held level, the level shown, and any business-wide level. */
export interface Row {
  readonly places: readonly Place[];
  readonly level: Held;
  readonly shown: Held;
  /** On the clients scope, the level the person holds over the whole business, if any. */
  readonly broader: Held;
}

/** The actions a person holds over one place, by permission. */
function heldAt(person: Person, kind: string, id: string | null): ReadonlyMap<string, string[]> {
  const by = new Map<string, string[]>();
  for (const grant of person.grants)
    if (grant.scope.kind === kind && grant.scope.id === id)
      by.set(grant.collection, [...(by.get(grant.collection) ?? []), grant.action]);
  return by;
}

/** Each permission's row over a scope: business-wide, or each picked client apart. */
function rowsOf(
  person: Person,
  scope: Scope,
  picked: ReadonlySet<string>,
  chosen: ReadonlyMap<string, Level>,
): ReadonlyMap<string, Row> {
  const business = heldAt(person, 'business', null);
  const ids: readonly (string | null)[] = scope === 'business' ? [null] : [...picked];
  const holdings = ids.map((id) => ({
    id,
    by: id === null ? business : heldAt(person, 'party', id),
  }));
  return new Map(
    COLLECTIONS.map((collection) => {
      const places = holdings.map(({ id, by }) => ({
        clientId: id,
        held: by.get(collection) ?? [],
      }));
      const levels = new Set(places.map((place) => levelOf(collection, place.held)));
      const [only = 'none'] = levels;
      const level: Held = levels.size <= 1 ? only : 'custom';
      const broader =
        scope === 'business' ? 'none' : levelOf(collection, business.get(collection) ?? []);
      return [collection, { places, level, shown: chosen.get(collection) ?? level, broader }];
    }),
  );
}

/** The actions a level gives a permission. */
export const actionsOf = (collection: string, level: Level): readonly string[] =>
  offered(collection).get(level) ?? [];

/** Whether a level may be chosen: no place holds anything outside it, and it gives some place something. */
export const canChoose = (collection: string, row: Row, level: Level): boolean => {
  const actions = actionsOf(collection, level);
  return (
    row.places.every((place) => place.held.every((action) => actions.includes(action))) &&
    row.places.some((place) => actions.some((action) => !place.held.includes(action)))
  );
};

/** The grants a set of actions needs at each place lacking them, in level order. */
const stepsFor = (collection: string, row: Row, giving: ReadonlySet<string>): GrantStep[] =>
  row.places.flatMap((place) =>
    levelsOf(collection)
      .filter((action) => giving.has(action) && !place.held.includes(action))
      .map((action) => ({ collection, action, clientId: place.clientId })),
  );

/** The grants the chosen levels and ticked actions need, permission by permission. */
const stepsOf = (
  chosen: ReadonlyMap<string, Level>,
  ticked: ReadonlySet<string>,
  rowFor: (collection: string) => Row,
): GrantStep[] =>
  COLLECTIONS.flatMap((collection) => {
    const level = chosen.get(collection);
    const giving = new Set([
      ...(level === undefined ? [] : actionsOf(collection, level)),
      ...levelsOf(collection).filter((action) => ticked.has(`${collection}:${action}`)),
    ]);
    return stepsFor(collection, rowFor(collection), giving);
  });

/** View chosen on each permission showing no access, and ticked on the rest offering it. */
function withView(
  chosen: ReadonlyMap<string, Level>,
  ticked: ReadonlySet<string>,
  rowFor: (collection: string) => Row,
): { chosen: ReadonlyMap<string, Level>; ticked: ReadonlySet<string> } {
  const nextChosen = new Map(chosen);
  const nextTicked = new Set(ticked);
  for (const collection of COLLECTIONS) {
    if (!offered(collection).has('view') || chosen.has(collection)) continue;
    if (rowFor(collection).shown === 'none') nextChosen.set(collection, 'view');
    else
      for (const action of actionsOf(collection, 'view')) nextTicked.add(`${collection}:${action}`);
  }
  return { chosen: nextChosen, ticked: nextTicked };
}

/** The chosen levels still choosable at the places picked now, so a change of places never takes something away. */
function stillChoosable(
  person: Person,
  scope: Scope,
  picked: ReadonlySet<string>,
  chosen: ReadonlyMap<string, Level>,
): ReadonlyMap<string, Level> {
  const held = rowsOf(person, scope, picked, new Map());
  return new Map(
    [...chosen].filter(([collection, level]) => {
      const row = held.get(collection);
      return row !== undefined && canChoose(collection, row, level);
    }),
  );
}

/** A set of ticks without one permission's. */
const withoutTicks = (ticks: ReadonlySet<string>, collection: string): ReadonlySet<string> =>
  new Set([...ticks].filter((key) => !key.startsWith(`${collection}:`)));

/** Whether a row gives any access once the pending choices are sent: a level, or a Details tick. */
const givesAny = (row: Row, ticked: ReadonlySet<string>, collection: string): boolean =>
  row.shown !== 'none' || [...ticked].some((key) => key.startsWith(`${collection}:`));

/** The chosen levels with one more choice: a level choosable here, or back to what is held when chosen again. */
function chosenWith(
  chosen: ReadonlyMap<string, Level>,
  collection: string,
  level: Level,
  row: Row,
): ReadonlyMap<string, Level> {
  const next = new Map(chosen);
  if (next.get(collection) === level) next.delete(collection);
  else if (canChoose(collection, row, level)) next.set(collection, level);
  return next;
}

/** The grant screen's choices, and the steps they make against what is held. */
export function useChoices(person: Person) {
  const [scope, setScope] = useState<Scope>('business');
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [chosen, setChosen] = useState<ReadonlyMap<string, Level>>(new Map());
  const [ticked, setTicked] = useState<ReadonlySet<string>>(new Set());
  const valid = stillChoosable(person, scope, picked, chosen);
  const rows = rowsOf(person, scope, picked, valid);
  const rowFor = (collection: string): Row =>
    rows.get(collection) ?? { places: [], level: 'none', shown: 'none', broader: 'none' };
  const steps = stepsOf(valid, ticked, rowFor);
  const clients = scope === 'business' ? null : [...picked];
  const plan: GrantPlan = { kind: 'steps', steps, clients };
  /** Choose a level for a permission in place of its Details ticks, or go back to what is held when chosen again. */
  const choose = (collection: string, level: Level): void => {
    setChosen(chosenWith(valid, collection, level, rowFor(collection)));
    setTicked(withoutTicks(ticked, collection));
  };
  /** View on every permission offering it, given at each place lacking it; nothing held is taken away. */
  const viewEverywhere = (): void => {
    const next = withView(valid, ticked, rowFor);
    setChosen(next.chosen);
    setTicked(next.ticked);
  };
  /** Cancel every pending choice: each row goes back to what is held. */
  const clear = (): void => {
    setChosen(new Map());
    setTicked(new Set());
  };
  const tick = (key: string): void => setTicked(toggled(ticked, key));
  const gives = (collection: string): boolean => givesAny(rowFor(collection), ticked, collection);
  /** What the person has chosen so far, so an open review closes when it changes. */
  const choices = JSON.stringify([scope, [...picked], [...chosen], [...ticked]]);
  return {
    scope,
    setScope,
    picked,
    setPicked,
    ticked,
    tick,
    rowFor,
    gives,
    choose,
    viewEverywhere,
    clear,
    plan,
    ready: steps.length > 0,
    choices,
  };
}

export type Choices = ReturnType<typeof useChoices>;
