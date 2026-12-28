// SPDX-License-Identifier: AGPL-3.0-only
//
// The marks a person's own row keeps of the pages that saved it (#716), as SQL
// for the one upsert that writes the row: `person_preferences` and
// `person_availability` keep them alike (`save_marks`). The upsert takes the
// row's lock and judges after it, so of two saves that meet, the one that waits
// sees the mark the other left.

/** The save's page and its number there; two nulls for a save that carries neither. */
export interface SaveMark {
  readonly page: string;
  readonly count: number;
}

/** How many pages' marks a row keeps, the latest to save; past it the oldest is forgotten. */
export const SAVE_MARKS_KEPT = 64;

export const saveMarkParams = (mark: SaveMark | undefined): [string | null, number | null] =>
  mark === undefined ? [null, null] : [mark.page, mark.count];

/** The mark in `$first` (page) and `$first + 1` (number), as the object a new row starts with. */
export const newMark = (first: number): string =>
  `(case when $${String(first)}::text is null then '{}'::jsonb
     else jsonb_build_object($${String(first)}::text,
       jsonb_build_object('n', $${String(first + 1)}::bigint, 'at', clock_timestamp())) end)`;

/**
 * The marks row `alias` keeps once this save is stored: the latest others and
 * its own. A save that brings no mark takes no place, so it leaves them all.
 */
export const marksAfter = (alias: string, first: number): string =>
  `case when $${String(first)}::text is null then ${alias}.save_marks
     else (select coalesce(jsonb_object_agg(kept.key, kept.value), '{}'::jsonb)
             from (select m.key, m.value from jsonb_each(${alias}.save_marks) m
                    where m.key <> $${String(first)}::text
                    order by (m.value ->> 'at')::timestamptz desc
                    limit ${String(SAVE_MARKS_KEPT - 1)}) kept) || excluded.save_marks end`;

/** Whether this save is not one its own page has already followed on row `alias`. */
export const notFollowed = (alias: string, first: number): string =>
  `($${String(first)}::text is null
    or coalesce((${alias}.save_marks -> $${String(first)}::text ->> 'n')::bigint, 0)
         < $${String(first + 1)}::bigint)`;
