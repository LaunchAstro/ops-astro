// SPDX-License-Identifier: AGPL-3.0-only
//
// What the detector holds for one scope, the newest last: events, each its own,
// and records by name, so one handed out again takes its earlier place (#3999).

export type Tally = Map<string | symbol, { readonly at: number; readonly weight: number }>;

/** Forgets what is past the window: the oldest stand first. */
export function expire(tally: Tally, windowMs: number, at: number): void {
  for (const [name, event] of tally) {
    if (at - event.at < windowMs) break;
    tally.delete(name);
  }
}

/** Adds what is new at `at`, forgets what is past the window, and says how much is left. */
export function count(
  tally: Tally,
  added: Iterable<readonly [string | symbol, number]>,
  windowMs: number,
  at: number,
): number {
  expire(tally, windowMs, at);
  for (const [name, weight] of added) {
    tally.delete(name);
    tally.set(name, { at, weight });
  }
  let sum = 0;
  for (const event of tally.values()) sum += event.weight;
  return sum;
}

/** Keeps the newest `most`: a count never needs more than raises its alert. */
export function keepNewest(tally: Tally, most: number): void {
  for (const name of tally.keys()) {
    if (tally.size <= most) break;
    tally.delete(name);
  }
}
