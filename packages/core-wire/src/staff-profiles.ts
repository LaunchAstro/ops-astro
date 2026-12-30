// SPDX-License-Identifier: AGPL-3.0-only
// Profile routes are on the person prefix only, beside account availability.
export const ACCOUNT_PROFILE_PATH = '/account/profile';
export const ACCOUNT_PROFILES_PATH = '/account/profiles';

export const STAFF_IDLE_MS: number = 5 * 60_000;

/** The most photo versions one directory read may say it holds. */
export const KNOWN_PHOTOS_LIMIT = 500;

/** Only the signed-in person's business colleagues see these fields. */
export interface StaffProfile {
  readonly actorId: string;
  readonly personId: string;
  readonly name: string;
  readonly pronunciation: string;
  readonly about: string;
  /** Null for none, and for one whose `photoVersion` the caller said it holds (`knownPhotos`). */
  readonly photo: string | null;
  /** Names these photo bytes, and changes with them; absent without a photo, and on a save's answer. */
  readonly photoVersion?: string;
  readonly timeZone: string | null;
  /**
   * Absent where this API process has no live connection source (a hosted
   * function): unknown is never shown as Offline (#1277).
   */
  readonly presence?: StaffPresence;
}

export type StaffPresence = 'online' | 'away' | 'offline';
