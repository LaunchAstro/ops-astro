// SPDX-License-Identifier: AGPL-3.0-only
//
// The keys this session holds, as `session.capabilities` answers them, for the
// frame to hide what a person holds no key for (#2579): a menu item or tab
// they cannot use is not drawn, rather than opened into a refusal. The server
// stays the authority; this only decides what is offered. Until the answer
// lands (or if it fails) nothing is hidden, so a slow read never hides a page
// the person may open.

import { useEffect, useState } from 'react';
import type { CapabilitiesResult } from '../../../../packages/core-wire/src/index.ts';
import type { OperationsClient } from '../operations/client.ts';

/** `collection:action` keys held, or null while not known. */
export type HeldKeys = ReadonlySet<string> | null;

export function useHeldKeys(client: OperationsClient, signedIn: boolean): HeldKeys {
  const [held, setHeld] = useState<{ readonly of: OperationsClient; readonly keys: HeldKeys }>({
    of: client,
    keys: null,
  });
  useEffect(() => {
    if (!signedIn) return;
    let live = true;
    void client
      .read<CapabilitiesResult>('session.capabilities', {})
      .then((answer) => {
        if (!live || !('value' in answer)) return null;
        const keys = new Set(
          answer.value.grants.map((grant) => `${grant.collection}:${grant.action}`),
        );
        setHeld({ of: client, keys });
        return null;
      })
      .catch(() => null);
    return () => {
      live = false;
    };
  }, [client, signedIn]);
  return held.of === client ? held.keys : null;
}

/** Whether `key` may be offered: held, or not yet known. */
export const mayOffer = (held: HeldKeys, key: string | undefined): boolean =>
  key === undefined || held === null || held.has(key);
