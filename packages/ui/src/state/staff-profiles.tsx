// SPDX-License-Identifier: AGPL-3.0-only
import {
  createContext,
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
} from 'react';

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

/** A profile save that failed after its editor closed, and the two moves on it. */
export interface LateSave {
  readonly failed: boolean;
  readonly report: () => void;
  readonly clear: () => void;
}

const LATE_SAVE = createContext<LateSave>({ failed: false, report: () => {}, clear: () => {} });

export const useLateSave = (): LateSave => useContext(LATE_SAVE);

/**
 * Keeps a late failure above the person menu, which is made anew with each face.
 * It falls with its `owner`: a save sent under another login or business is not told here.
 */
export function LateSaveProvider(props: {
  readonly owner: string;
  readonly children: ReactNode;
}): ReactElement {
  const owner = useMemo(() => ({}), [props.owner]);
  const latest = useRef(owner);
  latest.current = owner;
  const [failed, setFailed] = useState<object | null>(null);
  const late = useMemo(
    () => ({
      failed: failed === owner,
      report: () => {
        if (latest.current === owner) setFailed(owner);
      },
      clear: () => {
        setFailed(null);
      },
    }),
    [failed, owner],
  );
  return <LATE_SAVE.Provider value={late}>{props.children}</LATE_SAVE.Provider>;
}
