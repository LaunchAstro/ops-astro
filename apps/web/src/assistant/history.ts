// SPDX-License-Identifier: AGPL-3.0-only
import { useEffect, useMemo, useRef, useState } from 'react';
import type { AssistantHistory, AssistantPast } from '@launchastro/ui';
import type { ConversationListResult } from '../../../../packages/core-wire/src/index.ts';
import { isRefusal, isUnavailable, type OperationsClient } from '../operations/client.ts';
import { useLiveRefresh } from '../data/live-refresh.ts';
import { reopened, select } from './chats.ts';
import { readOne } from './conversation-transcript.ts';
import type { Store } from './store.ts';

function useHistoryOwner(client: OperationsClient) {
  const identity = useMemo(() => ({}), [client]);
  const owner = useRef(identity);
  owner.current = identity;
  useEffect(
    () => () => {
      if (owner.current === identity) owner.current = {};
    },
    [identity],
  );
  return { identity, owner };
}

/** The history list: read when shown; a row reopens its conversation as a tab. */
export function useHistoryList(client: OperationsClient, store: Store): AssistantHistory {
  const [past, setPast] = useState<readonly AssistantPast[] | null>(null);
  const [said, setSaid] = useState<string | null>(null);
  const generation = useRef(0);
  const shown = useRef(false);
  const { identity, owner } = useHistoryOwner(client);
  const servedFor = useRef(identity);
  const onShow = (): void => {
    shown.current = true;
    servedFor.current = identity;
    const request = ++generation.current;
    setPast(null);
    setSaid(null);
    void (async () => {
      const answer = await client.read<ConversationListResult>('conversation.list', {});
      if (request !== generation.current || owner.current !== identity) return;
      if (isUnavailable(answer)) setSaid(answer.because);
      else if (isRefusal(answer)) setSaid(answer.fixes[0] ?? answer.code);
      else setPast(answer.value.conversations);
    })();
  };
  useLiveRefresh(client, undefined, 'agent-history', () => {
    if (shown.current) onShow();
  });
  const onOpen = (id: string): void => {
    setSaid(null);
    const open = store.now().chats.find((chat) => chat.conversationId === id);
    if (open !== undefined) {
      store.update((current) => select(current, open.key));
      return;
    }
    void (async () => {
      const read = await readOne(client, id);
      if (owner.current !== identity) return;
      if (typeof read === 'string') setSaid(read);
      else store.update((current) => reopened(current, [read]));
    })();
  };
  return {
    past: servedFor.current === identity ? past : null,
    said: servedFor.current === identity ? said : null,
    onShow,
    onOpen,
  };
}
