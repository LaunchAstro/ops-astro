// SPDX-License-Identifier: AGPL-3.0-only
import { useEffect, useMemo, useRef } from 'react';
import type { OperationsClient } from '../operations/client.ts';
import { hubOf } from './live.ts';
import { tabRollupFloor } from './rollup-floor.ts';

/** Refresh a mounted read without replacing its form, cursor or pending write. */
export function useLiveRefresh(
  client: OperationsClient,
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
    const changed = (): void => {
      if (queued || !active || current.current !== subscription) return;
      queued = true;
      queueMicrotask(() => {
        queued = false;
        if (active && current.current === subscription) callback.current();
      });
    };
    const off = hubOf(client).follow(topic, changed, { floor: false });
    const floorOff = tabRollupFloor().follow(changed);
    return () => {
      active = false;
      off();
      floorOff();
    };
  }, [client, topic, subscription, enabled]);
}
