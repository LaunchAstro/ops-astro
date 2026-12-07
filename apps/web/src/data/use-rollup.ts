// SPDX-License-Identifier: AGPL-3.0-only
//
// `useRead`'s rollup floor (C4 CS-1.2), moved out of `use-read.ts`. A read in
// flight is the projection's `reading`: a kept answer read again quietly is one
// too, though it is not `loading` (#2596, #2616).

import { useEffect } from 'react';
import type { AuthorisedRead } from './authorised-read.ts';
import { FLOOR_MS } from './live.ts';
import type { RollupFloor } from './rollup-floor.ts';

/**
 * How long a read in flight is waited for before a floor tick asks again:
 * three floors, less half of one, so a tick that runs a little early still
 * counts as the fourth.
 */
const ROLLUP_PATIENCE_MS = 3 * FLOOR_MS - FLOOR_MS / 2;

/**
 * Re-read on the rollup floor (C4 CS-1.2). A tick waits for the read in flight
 * rather than superseding it: a newer read would retire its answer, so reads
 * slower than the floor would never land. Reads have no transport timeout, so
 * a read still in flight `ROLLUP_PATIENCE_MS` after a tick first found it is
 * superseded, and a revoke still draws. A kept answer read again quietly is
 * a read in flight too, though it is not `loading` (`reading`, Sol S2607-5).
 * The wait is time on the monotonic
 * clock, so tab-shows do not shorten it, and every re-read (`waitedFrom` is
 * cleared by `reread`) starts it again. With no projection to wait on (a
 * coalescing read, whose reload does its own waiting) every tick reloads.
 */
export function useRollup<T>(
  rollup: RollupFloor | undefined,
  readRef: { readonly current: AuthorisedRead<T> | null } | null,
  waitedFrom: { current: number | null },
  reload: () => void,
): void {
  useEffect(
    () =>
      rollup?.follow(() => {
        if (readRef?.current?.reading === true) {
          const now = performance.now();
          waitedFrom.current ??= now;
          if (now - waitedFrom.current < ROLLUP_PATIENCE_MS) return;
        }
        reload();
      }),
    [rollup, readRef, waitedFrom, reload],
  );
}
