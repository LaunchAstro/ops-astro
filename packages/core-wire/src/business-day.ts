// SPDX-License-Identifier: AGPL-3.0-only
//
// The business's day. Every screen that says today or overdue reads it here,
// so two of them never disagree, whatever clock the reader's machine keeps.

/** The clock the business dates by. */
export const BUSINESS_CLOCK = 'Australia/Brisbane';

/** The business's day at `now`, as `YYYY-MM-DD`. */
export function todayOn(now: Date): string {
  // en-CA writes a date as YYYY-MM-DD.
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: BUSINESS_CLOCK,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
}
