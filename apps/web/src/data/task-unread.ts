// SPDX-License-Identifier: AGPL-3.0-only
//
// The reader's own tasks where a message waits (#4058), read once for the
// sidebar and kept right without a reload: a message, a mention or a lost access
// arrives on the `board` topic of the tab's one stream (C4). The reader's own
// marker says nothing there, so a mark made here re-reads this tab at once and
// is told to the browser's others (`read-elsewhere.ts`).

import { useEffect } from 'react';
import type { UnreadTasksResult } from '../../../../packages/core-wire/src/index.ts';
import type { OperationsClient } from '../operations/client.ts';
import { BOARD } from './board-live.ts';
import { hubOf } from './live.ts';
import { hearRead, sayRead } from './read-elsewhere.ts';
import { useRead } from './use-read.ts';

/** Each client's lists being shown, by what re-reads them. */
const shownBy = new WeakMap<OperationsClient, Set<() => void>>();

/** The reader's marker on a task moved here: read again, here and in the other tabs. */
export function taskMarkedRead(client: OperationsClient): void {
  for (const read of shownBy.get(client) ?? []) read();
  sayRead();
}

/** The tasks where something waits, newest first; null while unread, refused or failed. */
export function useUnreadTasks(
  client: OperationsClient,
  grantKey: string,
): UnreadTasksResult['unreadTasks'] | null {
  const { state, own, refresh } = useRead<UnreadTasksResult>({
    grantKey,
    run: () => client.read<UnreadTasksResult>('task.unread', {}),
    deps: [client],
    live: { hub: hubOf(client), topic: () => BOARD },
  });
  useEffect(() => {
    const shown = shownBy.get(client) ?? new Set();
    shownBy.set(client, shown.add(refresh));
    const deaf = hearRead(refresh);
    return () => {
      shown.delete(refresh);
      deaf();
    };
  }, [client, refresh]);
  if (!own) return null;
  if (state.outcome === 'ready' || state.outcome === 'empty')
    return state.value?.unreadTasks ?? null;
  return state.outcome === 'loading' ? (state.previous?.unreadTasks ?? null) : null;
}
