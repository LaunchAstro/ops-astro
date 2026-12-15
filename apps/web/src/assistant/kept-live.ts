// SPDX-License-Identifier: AGPL-3.0-only
import { useEffect, useRef, type RefObject } from 'react';
import type { OperationsClient } from '../operations/client.ts';
import { hubOf } from '../data/live.ts';
import { useLiveRefresh } from '../data/live-refresh.ts';
import { transcript } from './chats.ts';
import { readOne } from './conversation-transcript.ts';
import type { Store } from './store.ts';

type Owner = { readonly client: OperationsClient; readonly grantKey: string | undefined };

function useTranscriptOwner(client: OperationsClient, grantKey: string | undefined) {
  const pending = useRef(new Set<string>());
  const owner = useRef({ client, grantKey });
  if (owner.current.client !== client || owner.current.grantKey !== grantKey) {
    owner.current = { client, grantKey };
    pending.current.clear();
  }
  useEffect(() => {
    const at = owner.current;
    return () => {
      if (owner.current === at) owner.current = { client, grantKey };
      pending.current.clear();
    };
  }, [client, grantKey]);
  return { owner, pending };
}

function refreshTranscripts(
  client: OperationsClient,
  store: Store,
  owner: RefObject<Owner>,
  pending: RefObject<Set<string>>,
): void {
  const at = owner.current;
  for (const chat of store.now().chats) {
    if (chat.conversationId === null) continue;
    if ((store.now().answering[chat.key] ?? 0) > 0) {
      pending.current.add(chat.key);
      continue;
    }
    pending.current.delete(chat.key);
    void readOne(client, chat.conversationId).then((read) => {
      if (owner.current !== at) return null;
      store.update((state) => ({
        ...state,
        chats: state.chats.map((current) => {
          if ((state.answering[chat.key] ?? 0) > 0) {
            pending.current.add(chat.key);
            return current;
          }
          if (current !== chat) return current;
          if (typeof read === 'string')
            return {
              ...current,
              messages: [
                { id: `refresh-failed-${chat.key}`, role: 'failed', body: read, cites: [] },
              ],
            };
          return {
            ...current,
            title: read.title,
            messages: read.messages,
            taskId: read.taskId ?? null,
            reading: false,
          };
        }),
      }));
      return null;
    });
  }
}

function useConversationTopics(
  client: OperationsClient,
  grantKey: string | undefined,
  store: Store,
  owner: RefObject<Owner>,
  refresh: () => void,
  limit: number,
): void {
  const refreshRef = useRef(refresh);
  refreshRef.current = refresh;
  const ids = store.state.chats
    .map((chat) => chat.conversationId)
    .filter((id) => id !== null)
    .slice(-limit)
    .join(' ');
  useEffect(() => {
    const at = owner.current;
    let active = true;
    const off =
      ids === ''
        ? []
        : ids.split(' ').map((id) =>
            hubOf(client).follow(
              `agent-conversation:${id}`,
              () => {
                if (active && owner.current === at) refreshRef.current();
              },
              { floor: false },
            ),
          );
    return () => {
      active = false;
      for (const stop of off) stop();
    };
  }, [client, grantKey, ids]);
}

function useOpeningTranscripts(client: OperationsClient, store: Store, owner: RefObject<Owner>) {
  const reads = useRef(new Map<string, Promise<void>>());

  useEffect(() => {
    const at = owner.current;
    for (const chat of store.now().chats) {
      const id = chat.conversationId;
      if (id === null || chat.messages.length > 0) continue;
      const landed = (async () => {
        const read = await readOne(client, id);
        if (owner.current !== at) return;
        const failed = { id: `kept-failed-${id}`, role: 'failed' as const, body: '', cites: [] };
        const into = typeof read === 'string' ? { messages: [{ ...failed, body: read }] } : read;
        store.update((current) => transcript(current, chat.key, into));
      })();
      reads.current.set(chat.key, landed);
    }
    // Once, as the drawer opens: later tabs are read as they are reopened.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return reads;
}

/** Defer live transcript reads through active replies, keeping the draft above the read. */
export function useKeptTranscripts(
  client: OperationsClient,
  grantKey: string | undefined,
  store: Store,
  limit: number,
) {
  const { owner, pending } = useTranscriptOwner(client, grantKey);
  const refresh = (): void => refreshTranscripts(client, store, owner, pending);
  useLiveRefresh(client, grantKey, 'agent-history', refresh);
  useEffect(() => {
    if (
      store.state.chats.some(
        (chat) => pending.current.has(chat.key) && (store.state.answering[chat.key] ?? 0) === 0,
      )
    )
      refresh();
    // A live change deferred by an active reply resumes when that reply settles.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [store.state.answering]);
  useConversationTopics(client, grantKey, store, owner, refresh, limit);
  const reads = useOpeningTranscripts(client, store, owner);
  return async (key: string): Promise<void> => await reads.current.get(key);
}
