// SPDX-License-Identifier: AGPL-3.0-only
import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  type ReactElement,
  type ReactNode,
} from 'react';
import { STAFF_PROFILES, type StaffProfiles } from '@launchastro/ui';
import { STAFF_IDLE_MS, type StaffProfile } from '../../../packages/core-wire/src/index.ts';
import { SignedInName } from './app-state.ts';
import { RETIRED, useRead } from './data/use-read.ts';
import type { OperationsClient } from './operations/client.ts';
import { BOARD } from './data/board-live.ts';
import { FLOOR_MS, hubOf } from './data/live.ts';
import { tabRollupFloor } from './data/rollup-floor.ts';

const INTERACTIONS = ['keydown', 'pointerdown', 'pointermove', 'wheel', 'touchstart'] as const;
const PRESENCE = new Set<unknown>(['online', 'away', 'offline']);

interface Directory {
  readonly personId: string;
  readonly profiles: readonly StaffProfile[];
}

export function StaffDirectory(props: {
  readonly client: OperationsClient | null;
  readonly grantKey: string;
  readonly name: string | null;
  readonly children: ReactNode;
}): ReactElement {
  const { client, grantKey } = props;
  // Only visible entry or trusted input starts a new five minutes. Polls and
  // stream reconnects report the time left, never a new period.
  const activeUntil = useRef(0);
  const reportedUntil = useRef(0);
  useLayoutEffect(() => {
    activeUntil.current = document.hidden ? 0 : Date.now() + STAFF_IDLE_MS;
  }, [grantKey]);
  const { state, reload, own } = useRead<Directory>({
    grantKey,
    deps: [client],
    ...(client ? { rollup: tabRollupFloor() } : {}),
    run: () => {
      if (!client) return Promise.resolve(RETIRED);
      reportedUntil.current = activeUntil.current;
      return client.staffProfiles(Math.min(STAFF_IDLE_MS, activeUntil.current - Date.now()));
    },
  });
  const value = state.outcome === 'loading' ? state.previous : state.value;
  const directory = useMemo<StaffProfiles>(() => {
    const people = new Map<string, StaffProfile>();
    if (client && own && value && Array.isArray(value.profiles)) {
      for (const profile of value.profiles) {
        if (
          typeof profile?.personId === 'string' &&
          typeof profile.name === 'string' &&
          typeof profile.actorId === 'string' &&
          typeof profile.pronunciation === 'string' &&
          typeof profile.about === 'string' &&
          (profile.presence === undefined || PRESENCE.has(profile.presence)) &&
          (profile.timeZone === null || typeof profile.timeZone === 'string') &&
          (profile.photo === null ||
            (typeof profile.photo === 'string' &&
              profile.photo.length <= 32768 &&
              /^data:image\/jpeg;base64,[A-Za-z0-9+/]+=*$/u.test(profile.photo)))
        ) {
          people.set(profile.personId, profile);
        }
      }
    }
    if (!client || !value || !people.has(value.personId)) {
      return { you: null, people: new Map(), refresh: reload };
    }
    return {
      you: value.personId,
      people,
      byActor: new Map([...people.values()].map((profile) => [profile.actorId, profile])),
      refresh: reload,
      save: async (fields) => {
        const result = await client.saveProfile({
          ...fields,
          timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        });
        if (!('value' in result) || result.value?.profile?.personId !== value.personId)
          return false;
        reload();
        return true;
      },
    };
  }, [client, own, value, reload]);

  useEffect(() => {
    if (!client) return;
    const input = (event: Event): void => {
      if (!event.isTrusted || document.hidden) return;
      const now = Date.now();
      activeUntil.current = now + STAFF_IDLE_MS;
      if (reportedUntil.current <= now + FLOOR_MS) reload();
    };
    // Report any pending input before the tab's visible refreshes stop.
    const leaving = (): void => {
      if (!document.hidden && activeUntil.current > reportedUntil.current) reload();
    };
    window.addEventListener('blur', leaving);
    for (const kind of INTERACTIONS)
      window.addEventListener(kind, input, { passive: true, capture: true });
    return () => {
      window.removeEventListener('blur', leaving);
      for (const kind of INTERACTIONS) window.removeEventListener(kind, input, true);
    };
  }, [client, reload]);

  // The first board resync arrives after subscription. Task edits and inbox
  // changes don't alter connection status. The tab's rollup timer covers peers.
  useEffect(() => {
    if (!client) return;
    return hubOf(client).follow(
      BOARD,
      (change, joined) => {
        if (joined || change === 'closed') reload();
      },
      { floor: false },
    );
  }, [client, reload]);
  const me = directory.you === null ? null : directory.people.get(directory.you);
  return (
    <STAFF_PROFILES.Provider value={directory}>
      <SignedInName value={me?.name ?? props.name}>{props.children}</SignedInName>
    </STAFF_PROFILES.Provider>
  );
}
