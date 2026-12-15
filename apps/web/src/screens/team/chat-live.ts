// SPDX-License-Identifier: AGPL-3.0-only
import { useCallback, useRef, useState } from 'react';
import type { TeamConversations } from '@launchastro/ui';
import type { ChatConversationView } from '../../../../../packages/core-wire/src/index.ts';
import type { OperationsClient } from '../../operations/client.ts';
import { BOARD } from '../../data/board-live.ts';
import { hubOf } from '../../data/live.ts';
import { tabRollupFloor } from '../../data/rollup-floor.ts';

type Listed = readonly ChatConversationView[] | 'none' | null;

export function followList(
  client: OperationsClient,
  list: () => void,
  current: () => boolean,
): () => void {
  let queued = false;
  const refresh = (): void => {
    if (queued) return;
    queued = true;
    queueMicrotask(() => {
      queued = false;
      if (current()) list();
    });
  };
  const hub = hubOf(client);
  const stops = [
    hub.follow(BOARD, refresh, { floor: false }),
    hub.follow('account', refresh, { floor: false }),
    tabRollupFloor().follow(refresh),
  ];
  return () => {
    for (const stop of stops) stop();
  };
}

export function useActiveConversation(list: Listed) {
  const [active, setActive] = useState<string | null>(null);
  const current = useRef(list);
  current.current = list;
  const select = useCallback<NonNullable<TeamConversations['onSelect']>>((which) => {
    const listed = current.current;
    const id =
      which?.kind === 'group'
        ? which.id
        : Array.isArray(listed)
          ? (listed.find((view) => view.kind === 'direct' && view.members.includes(which?.id ?? ''))
              ?.conversationId ?? null)
          : null;
    setActive(id);
  }, []);
  return { active, select };
}
