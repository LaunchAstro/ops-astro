// SPDX-License-Identifier: AGPL-3.0-only
// Profile routes are on the person prefix only, beside account availability.
export const ACCOUNT_PROFILE_PATH = '/account/profile';
export const ACCOUNT_PROFILES_PATH = '/account/profiles';

export const STAFF_IDLE_MS: number = 5 * 60_000;

/** Only the signed-in person's business colleagues see these fields. */
export interface StaffProfile {
  readonly actorId: string;
  readonly personId: string;
  readonly name: string;
  readonly pronunciation: string;
  readonly about: string;
  readonly photo: string | null;
  readonly timeZone: string | null;
  readonly online: boolean;
  readonly idle?: true;
}
