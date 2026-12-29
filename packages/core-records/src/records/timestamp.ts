// SPDX-License-Identifier: AGPL-3.0-only
//
// Is this text a date the database takes, on a day the calendar has? The one check: the field
// engine, the commands and the voice app copies all ask it. Pure.

// A date, optionally a time, optionally a zone. Anything looser is a value
// the column will refuse after this function has said it was fine.
const ISO_8601 =
  /^(\d{4})-(\d{2})-(\d{2})(?:[Tt ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,6}))?)?(?:[Zz]|[+-](\d{2}):?(\d{2}))?)?$/u;

const DAYS_IN_MONTH = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31] as const;

function daysIn(year: number, month: number): number {
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  return month === 2 && leap ? 29 : (DAYS_IN_MONTH[month - 1] ?? 0);
}

/**
 * A timestamp a `timestamptz` column takes, by the column's own limits.
 *
 * `Date.parse` is more forgiving than the column: it reads '1' as the year
 * 2001, rolls 30 February over into March and takes an offset of +20:00, all
 * of which Postgres refuses, so `due: '2026-02-30'` would reach the column
 * and be answered as a fault. So the fields
 * are read from the shape and held to the column's ranges, measured against
 * Postgres 18: a year from 1, a real day of that month (proleptic Gregorian),
 * an hour to 23 or exactly 24:00:00, a minute to 59, and a zone within 15:59
 * either way. A leap second stays refused, as `Date.parse` refuses it: the
 * column would take it, but only by rolling it into the next minute.
 */
export function isTimestamp(value: string): boolean {
  const match = ISO_8601.exec(value);
  if (match === null) return false;
  const [, y, mo, d, h, mi, sec, fraction, zoneHours, zoneMinutes] = match.map((part) =>
    part === undefined ? undefined : Number(part),
  );
  const year = y ?? 0;
  const month = mo ?? 0;
  const day = d ?? 0;
  if (year < 1 || month < 1 || month > 12 || day < 1 || day > daysIn(year, month)) return false;
  const [hour, minute, second] = [h ?? 0, mi ?? 0, sec ?? 0];
  const midnightAfter = hour === 24 && minute === 0 && second === 0 && (fraction ?? 0) === 0;
  if ((hour > 23 && !midnightAfter) || minute > 59 || second > 59) return false;
  return (zoneHours ?? 0) <= 15 && (zoneMinutes ?? 0) <= 59;
}

// A whole instant: a date, a time to the second and a zone, as the voice app writes them.
const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/u;

/**
 * When something already happened: a whole instant `isTimestamp` takes, in year 1 or later in UTC
 * and not after now. Undefined for anything else. The answer holds milliseconds; a caller that
 * keeps the microseconds stores the text it was sent.
 */
export function pastInstantOf(value: unknown): Date | undefined {
  if (typeof value !== 'string' || !INSTANT.test(value) || !isTimestamp(value)) return undefined;
  const at = new Date(value);
  // The first day of year 1, east of UTC, is the year before it, which the database does not have.
  return at.getUTCFullYear() >= 1 && at.getTime() <= Date.now() ? at : undefined;
}
