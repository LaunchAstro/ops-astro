// SPDX-License-Identifier: AGPL-3.0-only
//
// The access list's read, `access.read`, and its latest answer, for a sender
// that consults it between the writes it sends. The answer is the one the
// read last took, ahead of the render that draws it, so a refusal or a newer
// list counts from the moment it arrives; it is held by the screen, not the
// lists, so a read that fails and recovers while a review is sending is still
// the one the sender goes by. After a refusal or an outage there is no list
// to go by.

import type { ReadState } from '../../data/authorised-read.ts';
import { useRead } from '../../data/use-read.ts';
import { hubOf } from '../../data/live.ts';
import { tabRollupFloor } from '../../data/rollup-floor.ts';
import type { OperationsClient } from '../../operations/client.ts';
import type { AccessReadResult } from '../../../../../packages/core-wire/src/index.ts';

/** The list a read stands on now: its answer, or the one kept while the next is read; none after a refusal or an outage. */
const standing = (state: ReadState<AccessReadResult>): AccessReadResult | null =>
  state.outcome === 'ready' || state.outcome === 'empty'
    ? state.value
    : state.outcome === 'loading'
      ? state.previous
      : null;

/** The access list's read, and its latest answer for a sender. */
export function useAccessRead(client: OperationsClient, grantKey: string) {
  const read = useRead<AccessReadResult>({
    live: { hub: hubOf(client), floor: false, topic: () => 'access' },
    rollup: tabRollupFloor(),
    grantKey,
    run: () => client.read<AccessReadResult>('access.read', {}),
    deps: [client],
  });
  /** The read as the screen's read last took it, ahead of the render that draws it. */
  const latest = (): AccessReadResult | null => {
    const { state } = read.now();
    return state === null ? null : standing(state);
  };
  return { ...read, latest };
}
