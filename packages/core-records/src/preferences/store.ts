// SPDX-License-Identifier: AGPL-3.0-only
//
// The one preference store (MP-2-11a): a person's own keys, one row each in
// `person_preferences`. Every function takes the person whose row it reaches;
// the command passes the caller, so there is no way to name someone else.
//
// The keys are closed: a key not in `PREFERENCE_KEYS` is refused, and each key
// admits one value shape. The guided tips (MP-2-11) are two keys: a save of
// `tips.dismissed` takes only `{}`, which is the reset, and a dismissal is
// merged into it by `dismissTip` alone. The widths are reserved here for the parts that
// draw them (MP-2-3 the rail, MP-3-2 the dock, MP-5-6 the columns), which may
// narrow their bounds; none of them adds a table.

import type { TenantQuery } from '../tenancy/database.ts';
import { isUuid } from '../tenancy/ids.ts';
import { marksAfter, newMark, notFollowed, saveMarkParams, type SaveMark } from './save-marks.ts';

/** A bounded personal ordering hint, never task authority or a task lookup. */
const TASK_PINS_MAX = 128;
const isTaskPins = (value: unknown): boolean =>
  Array.isArray(value) &&
  value.length <= TASK_PINS_MAX &&
  new Set(value).size === value.length &&
  Array.from(value).every((id: unknown) => isUuid(id) && id === id.toLowerCase());

/** A width or height in CSS pixels: a whole number no screen exceeds. */
const isLength = (value: unknown): boolean =>
  typeof value === 'number' && Number.isInteger(value) && value > 0 && value <= 10_000;

/** How many column ids one `columns.widths` row holds, and how long each may be. */
const COLUMNS_MAX = 64;
const COLUMN_ID_MAX = 64;

const isColumnWidths = (value: unknown): boolean =>
  typeof value === 'object' &&
  value !== null &&
  !Array.isArray(value) &&
  Object.keys(value).length <= COLUMNS_MAX &&
  Object.entries(value).every(([id, width]) => id.length <= COLUMN_ID_MAX && isLength(width));

/** A calendar day, `YYYY-MM-DD`, as the person's own browser counts it. */
const isDay = (value: unknown): boolean =>
  typeof value === 'string' && /^\d{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])$/u.test(value);

/** The to-do list's sort (MP-7-1, CS-7.24): one column and its direction, nothing more. */
const isTodoSort = (value: unknown): boolean => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const { key, direction, ...rest } = value as Readonly<Record<string, unknown>>;
  return (
    Object.keys(rest).length === 0 &&
    (key === 'task' || key === 'due' || key === 'priority') &&
    (direction === 'asc' || direction === 'desc')
  );
};

export type PreferenceKey =
  | 'appearance'
  | 'rail.width'
  | 'rail.collapsed'
  | 'dock.width'
  | 'task.chatWidth'
  | 'dock.sheetHeight'
  | 'columns.widths'
  | 'todos.sort'
  | 'tips.enabled'
  | 'tips.dismissed'
  | 'subtasks.showFinished'
  | 'history.showTrail'
  | 'tasks.pinned'
  | 'agent.jobList'
  | 'twoFactor.putAwayOn';

export const PREFERENCE_KEYS: { readonly [K in PreferenceKey]: (value: unknown) => boolean } = {
  /** Light, Dark or System; the default, System, is the absence of a row. */
  appearance: (value) => value === 'light' || value === 'dark' || value === 'system',
  'rail.width': isLength,
  /** The rail folded to its icon strip (MP-2-3); open, the default, is false or no row. */
  'rail.collapsed': (value) => typeof value === 'boolean',
  'dock.width': isLength,
  'task.chatWidth': isLength,
  'dock.sheetHeight': isLength,
  /** One width per column id. */
  'columns.widths': isColumnWidths,
  /** Due, earliest first, the default, is the absence of a row. */
  'todos.sort': isTodoSort,
  /** Guided tips on or off; on, the default, is the absence of a row. */
  'tips.enabled': (value) => typeof value === 'boolean',
  /** Only the reset: every dismissal is brought back at once. */
  'tips.dismissed': (value) =>
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    Object.keys(value).length === 0,
  /** The Agent pane's job list shown or hidden (MP-6-1, CS-6.2); shown is no row. */
  'agent.jobList': (value) => typeof value === 'boolean',
  /** A task's finished subtasks shown (MP-4-4, CS-4.27); hidden, the default, is no row. */
  'subtasks.showFinished': (value) => typeof value === 'boolean',
  /** The dock task panel's trail shown (MP-4-8, MP-4-16); folded, the default, is no row. */
  'history.showTrail': (value) => typeof value === 'boolean',
  /** Up to 128 unique canonical UUIDs; [] clears the person's pins. */
  'tasks.pinned': isTaskPins,
  /** The day the person put the two-factor bar away; it is back the next day. */
  'twoFactor.putAwayOn': isDay,
};

export function isPreferenceKey(key: string): key is PreferenceKey {
  return Object.hasOwn(PREFERENCE_KEYS, key);
}

/** Whether `value` is one `key` takes. An unknown key takes nothing. */
export function admitsPreference(key: string, value: unknown): boolean {
  return isPreferenceKey(key) && PREFERENCE_KEYS[key](value);
}

/**
 * Write `key` on `personId`'s own row, replacing a value saved before, unless
 * the page that made this save has already saved a later one here (#716).
 */
export async function savePreference(
  tx: TenantQuery,
  personId: string,
  key: PreferenceKey,
  value: unknown,
  mark?: SaveMark,
): Promise<void> {
  await tx.query(
    `insert into public.person_preferences as p (business_id, person_id, key, value, save_marks)
     values ($1, $2, $3, $4::text::jsonb, ${newMark(5)})
     on conflict (business_id, person_id, key)
       do update set value = excluded.value, saved_at = now(), save_marks = ${marksAfter('p', 5)}
       where ${notFollowed('p', 5)}`,
    [tx.businessId, personId, key, JSON.stringify(value), ...saveMarkParams(mark)],
  );
}

/**
 * Merge one dismissal into `personId`'s own `tips.dismissed`, in one statement:
 * the upsert takes the row's lock and merges into the value it finds there, so
 * a dismissal made at the same moment on another device is kept, never
 * overwritten. A tip not already held is refused past `limit` tips. Whether it
 * was written.
 */
export async function dismissTip(
  tx: TenantQuery,
  personId: string,
  entry: string,
  version: number,
  limit: number,
): Promise<boolean> {
  const rows = await tx.query(
    `insert into public.person_preferences as p (business_id, person_id, key, value)
     values ($1, $2, 'tips.dismissed', jsonb_build_object($3::text, $4::int))
     on conflict (business_id, person_id, key)
       do update set value = p.value || excluded.value, saved_at = now()
       where p.value ? $3::text
          or (select count(*) from jsonb_object_keys(p.value)) < $5
     returning 1`,
    [tx.businessId, personId, entry, version, limit],
  );
  return rows.length === 1;
}

/** `personId`'s saved keys. A key never saved is absent, not defaulted. */
export async function readPreferences(
  tx: TenantQuery,
  personId: string,
): Promise<Readonly<Record<string, unknown>>> {
  const rows = await tx.query<{ readonly key: string; readonly value: unknown }>(
    `select key, value from public.person_preferences
      where business_id = $1 and person_id = $2
      order by key`,
    [tx.businessId, personId],
  );
  return Object.fromEntries(rows.map((row) => [row.key, row.value]));
}
