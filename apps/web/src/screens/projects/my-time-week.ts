// SPDX-License-Identifier: AGPL-3.0-only
//
// My time's week (#2535), worked out in the reader's own zone: the browser's.
// A week runs from Monday midnight to the next Monday midnight, local, so a
// week across a daylight-saving change is an hour longer or shorter, and the
// server's window (at most eight days) takes either. The server answers the
// entries flat; they are grouped here by the local day each started on, with
// each day's finished minutes and the week's. A running timer has no minutes
// yet, so it adds nothing to a total until it stops.

import type { MyTimeEntry } from '../../../../../packages/core-wire/src/index.ts';

/** Monday midnight, local, of the week `at` falls in. */
export function weekStarting(at: Date): Date {
  const start = new Date(at.getFullYear(), at.getMonth(), at.getDate());
  // getDay: Sunday is 0, so Sunday goes back six days and Monday none.
  start.setDate(start.getDate() - ((start.getDay() + 6) % 7));
  return start;
}

/** The Monday `weeks` weeks from `start`, local midnight. */
export function shiftWeek(start: Date, weeks: number): Date {
  return new Date(start.getFullYear(), start.getMonth(), start.getDate() + 7 * weeks);
}

/** The read's window for the week from `start`: [Monday, next Monday), as instants. */
export function weekWindow(start: Date): { readonly since: string; readonly until: string } {
  return { since: start.toISOString(), until: shiftWeek(start, 1).toISOString() };
}

const pad = (value: number): string => String(value).padStart(2, '0');

/** A local calendar day as `YYYY-MM-DD`. */
export function localDay(at: Date): string {
  return `${String(at.getFullYear())}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`;
}

/** Minutes as a person reads them: "1h 30m", "2h", "45m", "0m". */
export function formatMinutes(minutes: number): string {
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (hours === 0) return `${String(rest)}m`;
  return rest === 0 ? `${String(hours)}h` : `${String(hours)}h ${String(rest)}m`;
}

export interface MyTimeDay {
  /** The local day, `YYYY-MM-DD`. */
  readonly day: string;
  /** Its first entry's start, for the heading's date. */
  readonly at: Date;
  readonly entries: readonly MyTimeEntry[];
  /** The day's finished minutes. */
  readonly minutes: number;
}

/** The entries by the local day each started on, days in order, each day's entries oldest first. */
export function daysOf(entries: readonly MyTimeEntry[]): readonly MyTimeDay[] {
  const byDay = new Map<string, MyTimeEntry[]>();
  const ordered = entries.toSorted((a, b) => a.startedAt.localeCompare(b.startedAt));
  for (const entry of ordered) {
    const day = localDay(new Date(entry.startedAt));
    byDay.set(day, [...(byDay.get(day) ?? []), entry]);
  }
  return [...byDay.entries()]
    .toSorted(([a], [b]) => a.localeCompare(b))
    .map(([day, held]) => ({
      day,
      at: new Date(held[0]?.startedAt ?? 0),
      entries: held,
      minutes: finishedMinutes(held),
    }));
}

/** The finished minutes among `entries`; a running timer has none yet. */
export function finishedMinutes(entries: readonly MyTimeEntry[]): number {
  return entries.reduce((total, entry) => total + (entry.minutes ?? 0), 0);
}
