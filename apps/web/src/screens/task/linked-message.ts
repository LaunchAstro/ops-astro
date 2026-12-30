// SPDX-License-Identifier: AGPL-3.0-only
//
// The message a task's address names after its `#` (#4055): a notification opens
// the message it is about. It is gone to once for each address, held above the
// read, so a reread that remounts the conversation does not move the reader again.

import { useMemo } from 'react';

export interface LinkedMessage {
  readonly id: string;
  /** True the first time only. */
  readonly take: () => boolean;
}

export function useLinkedMessage(address: string | undefined): LinkedMessage | null {
  return useMemo(() => {
    const id = new URL(address ?? '/', 'http://here').hash.slice(1);
    if (id === '') return null;
    let taken = false;
    return {
      id,
      take: () => {
        const first = !taken;
        taken = true;
        return first;
      },
    };
  }, [address]);
}
