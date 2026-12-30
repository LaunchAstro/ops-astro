// SPDX-License-Identifier: AGPL-3.0-only
//
// Opening a task takes its assignment off the bell (#4070): once the page is
// drawn in a window in front, for the person it is assigned to,
// `task.mark_read` says the task was opened, naming no message. A mark that
// fails is tried again when the window next comes to the front, unsaid.

import { useEffect } from 'react';
import { useStaffProfiles } from '@launchastro/ui';
import type { OperationsClient } from '../../operations/client.ts';

/** What each client has said already, so a reread of the same assignment says nothing twice. */
const opened = new WeakMap<OperationsClient, Set<string>>();

const inFront = (): boolean => document.visibilityState === 'visible' && document.hasFocus();

export function useTaskOpened(
  client: OperationsClient,
  grantKey: string,
  task:
    { readonly id: string; readonly assignee: { readonly personId: string } | null } | undefined,
): void {
  const { you } = useStaffProfiles();
  const id = task?.id;
  const mine = task?.assignee !== undefined && task.assignee?.personId === you;
  // Given to somebody else meanwhile: it may come back, and is then new again.
  useEffect(() => {
    if (id !== undefined && !mine) opened.get(client)?.delete(`${grantKey}\u0000${id}`);
  }, [client, grantKey, id, mine]);
  useEffect(() => {
    if (id === undefined || !mine) return;
    const said = opened.get(client) ?? new Set<string>();
    opened.set(client, said);
    const key = `${grantKey}\u0000${id}`;
    const look = (): void => {
      if (said.has(key) || !inFront()) return;
      said.add(key);
      void client.mutate('task.mark_read', { recordId: id }).then(
        (answer) => {
          if (!('value' in answer)) said.delete(key);
          return answer;
        },
        () => said.delete(key),
      );
    };
    look();
    window.addEventListener('focus', look);
    document.addEventListener('visibilitychange', look);
    return () => {
      window.removeEventListener('focus', look);
      document.removeEventListener('visibilitychange', look);
    };
  }, [client, grantKey, id, mine]);
}
