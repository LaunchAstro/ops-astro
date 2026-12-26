// SPDX-License-Identifier: AGPL-3.0-only
//
// What `preference.read` answers: the caller's own preferences (MP-2-11a),
// and, for a team member, whether the login they signed in with has a
// verified second factor, so the page can ask those who have none.
//
// The answer is of this login alone, as the sign-in's own rule reads it, never
// of the person: another login of theirs says nothing of this one (#2422). It
// is one yes or no, with no factor and no count. A client's login and an agent
// get no such field, so nothing here can ask them.

import {
  isStaff,
  loginHasVerifiedFactor,
  readPreferences,
  type Session,
  type TenantQuery,
} from '../../../core-records/src/index.ts';

export interface OwnPreferencesResult {
  readonly ok: true;
  readonly preferences: Readonly<Record<string, unknown>>;
  /** Whether the caller's own login has a verified second factor; staff alone are told. */
  readonly secondFactor?: boolean;
}

export async function readOwnPreferences(
  tx: TenantQuery,
  session: Session,
): Promise<OwnPreferencesResult> {
  const preferences = await readPreferences(tx, session.personId);
  const { presented } = session;
  if (presented === undefined || !(await isStaff(tx, session.personId)))
    return { ok: true, preferences };
  const secondFactor = await loginHasVerifiedFactor(tx, presented.subject);
  return { ok: true, preferences, secondFactor };
}
