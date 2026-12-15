// SPDX-License-Identifier: AGPL-3.0-only
import { createContext, useContext } from 'react';

export interface ProfileFields {
  readonly name: string;
  readonly pronunciation: string;
  readonly about: string;
  readonly photo: string | null;
}

export interface StaffProfile extends ProfileFields {
  readonly actorId: string;
  readonly personId: string;
  readonly timeZone: string | null;
  readonly online: boolean;
  readonly idle?: true;
}

export function connectionLabel(profile: StaffProfile): string {
  if (!profile.online) return 'Offline';
  return profile.idle ? 'Away' : 'Online';
}

export interface StaffProfiles {
  readonly you: string | null;
  readonly people: ReadonlyMap<string, StaffProfile>;
  readonly byActor?: ReadonlyMap<string, StaffProfile>;
  readonly refresh: () => void;
  readonly save?: (profile: ProfileFields) => Promise<boolean>;
}

export const STAFF_PROFILES = createContext<StaffProfiles>({
  you: null,
  people: new Map(),
  refresh: () => {},
});

export const useStaffProfiles = (): StaffProfiles => useContext(STAFF_PROFILES);
