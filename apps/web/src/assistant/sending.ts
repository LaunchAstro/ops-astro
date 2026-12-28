// SPDX-License-Identifier: AGPL-3.0-only
//
// What a tab's start and its corrections go through (`first-question.ts`), split
// from it for its line limit: the writes that name a conversation, and a fold's.
//
// **A fold's writes go last** (#2389, #2388): after what either tab had on its way, each as
// the tab stands when it goes, so the server ends on what the drawer shows.

import type { AssistantPage } from '@launchastro/ui';
import type { CallResult, CommandOutcome, OperationsClient } from '../operations/client.ts';
import type { Chat, StandingScope } from './chats.ts';
import type { Outcome } from './models.ts';
import type { Baseline } from './proposals.ts';
import type { Resends } from './resend.ts';
import { contested, currentWrite, type Write } from './started.ts';
import type { Store } from './store.ts';

export type Sent = Promise<CallResult<CommandOutcome>>;

/** What a start keeps beside its request: the page it carried, by reference, and the tab's scope. */
export interface Context {
  readonly page: AssistantPage | null;
  readonly scope: StandingScope;
}

/**
 * The tab's lost questions, and how an answer's edit is bound to a revision.
 * A replay's answer is bound to what its first attempt read, not this send's
 * fresh read, so an old proposal cannot overwrite newer work.
 */
export interface Replays {
  readonly resent: Resends<Context>;
  readonly keep: (
    reply: { readonly messageId: string; readonly body: string },
    at: Baseline | null,
  ) => void;
}

/** What a start goes through: the client, the drawer's own store, a write's report, the replays. */
export interface Sending {
  readonly client: OperationsClient;
  readonly store: Store;
  readonly report: (key: string, sent: Sent) => Promise<Outcome>;
  readonly replays: Replays;
  readonly model: (key: string, conversationId: string, model: string) => Promise<void>;
  /** Each tab's writes and questions so far, in turn; a fold's go behind both tabs'. */
  readonly turns: Map<string, Promise<string | null>>;
}

export const setScope = (
  client: OperationsClient,
  conversationId: string,
  page: AssistantPage,
): Sent => client.mutate('conversation.set_scope', { conversationId, page });

const setModel = (client: OperationsClient, conversationId: string, model: string): Sent =>
  client.mutate('conversation.set_model', { conversationId, model });

const written = (client: OperationsClient, conversationId: string, write: Write): Sent => {
  if (write.kind === 'rename') {
    return client.mutate('conversation.rename', { conversationId, title: write.title });
  }
  if (write.kind === 'set_model') return setModel(client, conversationId, write.model);
  return setScope(client, conversationId, write.page);
};

/** Each write in turn, as tab `key` stands when it goes. */
export async function correct(
  sending: Sending,
  key: string,
  id: string,
  writes: readonly Write[],
): Promise<void> {
  const { client, store, report } = sending;
  for (const write of writes) {
    const chat = store.chat(key);
    const current = chat === undefined ? null : currentWrite(chat, write);
    if (current === null) continue;
    // oxlint-disable-next-line no-await-in-loop -- each write in turn, as the tab made them
    if (current.kind === 'set_model') await sending.model(key, id, current.model);
    // oxlint-disable-next-line no-await-in-loop -- corrections follow the restored fields in order
    else await report(key, written(client, id, current));
  }
}

/** A fold's two tabs, each as it was just before. */
export interface Fold {
  readonly tab: Chat;
  readonly twin: Chat;
}

/**
 * A twin reopened on conversation `id` folds into unstarted tab `key` as its
 * start lands (`started`), so its lost questions move with it: a resend from
 * the folded tab replays its own identity. Both tabs as they were, or none.
 */
export function keptInto(sending: Sending, key: string, id: string): Fold | null {
  const { chats } = sending.store.now();
  const source = chats.find((chat) => chat.key === key);
  const twin = chats.find((chat) => chat.key !== key && chat.conversationId === id);
  if (source?.conversationId !== null || twin === undefined) return null;
  sending.replays.resent.fold(twin.key, key);
  return { tab: source, twin };
}

/** A fresh start's fold: its writes go behind both tabs' queues, which this start is still in. */
export function settleFold(
  sending: Sending,
  key: string,
  id: string,
  asked: Chat,
  fold: Fold,
): void {
  const writes = contested(asked, fold.tab, fold.twin);
  if (writes.length === 0) return;
  const ahead = [sending.turns.get(key), sending.turns.get(fold.twin.key)];
  const turn = Promise.all(ahead).then(async () => {
    await correct(sending, key, id, writes);
    return id;
  });
  sending.turns.set(key, turn);
}
