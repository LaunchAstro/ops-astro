// SPDX-License-Identifier: AGPL-3.0-only
import { useEffect, useMemo, useRef } from 'react';
import { hubOf, type LiveChange, type LiveClient } from './live.ts';
import { tabRollupFloor } from './rollup-floor.ts';

/**
 * Refresh a mounted read without replacing its form, cursor or pending write. A change to the
 * reader's own inbox alone, told on the board's topic, is not a change to any read followed here.
 */
export function useLiveRefresh(
  client: LiveClient,
  owner: string | undefined,
  topic: string,
  refresh: () => void,
  enabled = true,
): void {
  const subscription = useMemo(() => ({}), [client, owner, topic, enabled]);
  const current = useRef(subscription);
  current.current = subscription;
  const callback = useRef(refresh);
  callback.current = refresh;
  useEffect(() => {
    if (!enabled) return;
    let active = true;
    let queued = false;
    const changed = (change?: LiveChange): void => {
      if (change === 'inbox' || queued || !active || current.current !== subscription) return;
      queued = true;
      queueMicrotask(() => {
        queued = false;
        if (active && current.current === subscription) callback.current();
      });
    };
    const off = hubOf(client).follow(topic, changed, { floor: false });
    const floorOff = tabRollupFloor().follow(() => {
      changed();
    });
    return () => {
      active = false;
      off();
      floorOff();
    };
  }, [client, topic, subscription, enabled]);
}
