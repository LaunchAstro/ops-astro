// SPDX-License-Identifier: AGPL-3.0-only
//
// MP-7-11 CS-7.33, C36: the drawer's history and the tabs it keeps.
//
// **Kept for the session, as ids only.** Each started tab's conversation id is
// kept in the tab's `sessionStorage` (the rule the session lives under), under
// the session's own grant key, so a reload brings the tabs back and another
// person's sign-in reads its own key, not these. No title or words are kept: a
// copy left in the tab after sign-out is opaque ids, readable back only by
// their owner or a holder of the read-any grant (`conversation.read`'s own
// rule), who may read that conversation anyway. A tab not yet started holds
// nothing the server has and is not kept. What comes back from storage is read
// through a closed shape (the exact keys, a bounded list, ids in the uuid form)
// and anything else brings back nothing.
//
// **Read again when they come back.** A kept tab's transcript is never stored:
// it is `conversation.read`'s, read as the drawer opens, so a reply that landed
// after its response was lost is there, with its title. A question asked in a
// kept tab waits for that read, so the transcript never lands over it. A
// conversation reopened from the history list is read the same way. Reading
// writes nothing.

import { useEffect } from 'react';
import type { OperationsClient } from '../operations/client.ts';
import { isUuid, jsonSlot, tabStorage, type JsonSlot } from '../session/storage-slot.ts';
import { initial, reopened, select, type AssistantState } from './chats.ts';
import { useStore, type Store } from './store.ts';
import { useKeptTranscripts } from './kept-live.ts';

interface Kept {
  readonly selected: string | null;
  readonly tabs: readonly string[];
}

/** At most this many started tabs come back. */
export const KEPT_LIMIT = 8;

const isId = (value: unknown): value is string => isUuid(value) && value === value.toLowerCase();

const exactly = (value: object, keys: readonly string[]): boolean =>
  Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key));

function isKept(value: unknown): value is Kept {
  if (typeof value !== 'object' || value === null || !exactly(value, ['selected', 'tabs'])) {
    return false;
  }
  const { selected, tabs } = value as Record<string, unknown>;
  return (
    (selected === null || isId(selected)) &&
    Array.isArray(tabs) &&
    tabs.length <= KEPT_LIMIT &&
    tabs.every((tab) => isId(tab))
  );
}

const slotFor = (grantKey: string): JsonSlot<Kept> =>
  jsonSlot(tabStorage(), `ops-astro:drawer-tabs:${grantKey}`, isKept);

/** The drawer's first state: the session's kept tabs, unread, or one fresh tab. */
function keptState(grantKey: string | undefined): AssistantState {
  const kept = grantKey === undefined ? null : slotFor(grantKey).read();
  if (kept === null || kept.tabs.length === 0) return initial();
  const empty: AssistantState = { ...initial(), chats: [], selected: '', next: 1 };
  const tabs = reopened(
    empty,
    kept.tabs.map((conversationId) => ({
      conversationId,
      title: READING,
      messages: [],
      reading: true,
    })),
  );
  const chosen = tabs.chats.find((chat) => chat.conversationId === kept.selected);
  return chosen === undefined ? tabs : select(tabs, chosen.key);
}

function keptOf(state: AssistantState): Kept {
  const started = state.chats.filter((chat) => chat.conversationId !== null).slice(-KEPT_LIMIT);
  const selected = state.chats.find((chat) => chat.key === state.selected)?.conversationId ?? null;
  return {
    selected: started.some((chat) => chat.conversationId === selected) ? selected : null,
    tabs: started.map((chat) => chat.conversationId ?? ''),
  };
}

/** A kept tab's title until its read lands. */
const READING = 'Reading…';

/** The drawer's store, and each kept tab's read: a question asked there waits for it. */
export type KeptStore = Store & { readonly settled: (key: string) => Promise<void> };

/** The drawer's store from the session's kept tabs, read again on open, every change kept. */
export function useKeptStore(client: OperationsClient, grantKey?: string): KeptStore {
  const store = useStore(() => keptState(grantKey));
  const settled = useKeptTranscripts(client, grantKey, store, KEPT_LIMIT);
  useEffect(() => {
    if (grantKey !== undefined) slotFor(grantKey).write(keptOf(store.state));
  }, [grantKey, store.state]);
  return { ...store, settled };
}

export { useHistoryList } from './history.ts';
