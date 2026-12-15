// SPDX-License-Identifier: AGPL-3.0-only
//
// Staff presence from this process's own board streams (#3369). A person with
// a stream here is online until the activity their tabs last reported ends,
// then away; with none, they are not in the map. Only the local server has
// board streams: the hosted function mounts none, so it reports no presence.

/** The remaining-activity expiry a person's tabs in one business share. */
export interface Activity {
  until: number;
}

/** A tab's report: active until this time. */
export interface ActiveUntil {
  readonly personId: string;
  readonly activeUntil: number;
}

export type Connected = 'online' | 'away';

/** A person's tabs in one business share one expiry; closing the last stream drops it. */
export function sharedActivity(
  set: Iterable<{ readonly personId: string; readonly activity: Activity }>,
  personId: string,
): Activity {
  return [...set].find((tab) => tab.personId === personId)?.activity ?? { until: 0 };
}

/** Each person with a board stream here, a report from one of them first extending their expiry. */
export function connectedOn(
  set: Iterable<{ readonly personId: string; readonly activity: Activity }> | undefined,
  input?: ActiveUntil,
): ReadonlyMap<string, Connected> {
  const people = new Map<string, Connected>();
  const now = Date.now();
  for (const { personId, activity } of set ?? []) {
    if (input?.personId === personId) activity.until = Math.max(activity.until, input.activeUntil);
    people.set(personId, activity.until > now ? 'online' : 'away');
  }
  return people;
}
