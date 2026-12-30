// SPDX-License-Identifier: AGPL-3.0-only
//
// A read that did not arrive is tried again every 30 seconds, and each try holds no earlier
// answer. A part that draws nothing while it first reads would then take its error, and the
// Try again beside it, off the page at every try (#3931).

import { useRef } from 'react';
import type { ReadState } from './authorised-read.ts';
import { opensRead } from './use-read.ts';

/**
 * The state to draw: `state`, or while an outage is tried again, that outage. Any answer ends it,
 * a refusal included, and so does a first read: of another record, person or business.
 */
export function useKeptOutage<T>(state: ReadState<T>): ReadState<T> {
  const outage = useRef<ReadState<T> | null>(null);
  if (state.outcome === 'unavailable') outage.current = state;
  else if (state.outcome !== 'loading' || opensRead(state)) outage.current = null;
  return outage.current ?? state;
}
