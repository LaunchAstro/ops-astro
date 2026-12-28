// SPDX-License-Identifier: AGPL-3.0-only
import { createContext, useContext, useLayoutEffect, useRef } from 'react';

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
  /** Absent where no live connection source exists: show nothing, never Offline. */
  readonly presence?: 'online' | 'away' | 'offline';
}

const LABELS = { online: 'Online', away: 'Away', offline: 'Offline' } as const;

export function connectionLabel(profile: StaffProfile): string | null {
  return profile.presence === undefined ? null : LABELS[profile.presence];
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

/** Only the form that sent a save closes on its answer: a reopened editor holds a newer draft. */
export function useSaveAnswer(
  onClose: () => void,
  onLateFailure: () => void,
): (saved: boolean) => void {
  const open = useRef(false);
  useLayoutEffect(() => {
    open.current = true;
    return () => {
      open.current = false;
    };
  }, []);
  return (saved) => {
    if (saved && open.current) onClose();
    if (!saved && !open.current) onLateFailure();
  };
}
