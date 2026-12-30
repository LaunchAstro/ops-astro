// SPDX-License-Identifier: AGPL-3.0-only
//
// The Team screen's unsent chat words (#1339). A send's words become an entry
// before its command leaves, and leave only when the server takes them or the
// person discards them. A refusal keeps them for the person to edit; a send
// with no answer keeps its operation id, so Resend replays the same operation
// and the server posts the message once.
//
// Entries are kept in the tab's storage under the sign-in that wrote them
// (`grantKey`: business, person and session generation), so a reload shows
// them and another sign-in never does: its screen clears them on mounting.
// Only a mounted screen's outbox writes there, so an answer landing after a
// switch of sign-in never overwrites the next one's words. One found mid-send
// after a reload is unanswered: only a Resend under its own id can learn
// whether it landed. The page and the dock share one outbox while either is
// mounted, so neither writes its words over the other's.

import { useEffect, useState, useSyncExternalStore } from 'react';
import type { ChatBinding, TeamConversations, Unsent } from '@launchastro/ui';
import {
  isRefusal,
  isUnavailable,
  type CallResult,
  type OperationsClient,
} from '../../operations/client.ts';
import {
  isOperationId,
  isRecord,
  jsonSlot,
  type JsonSlot,
  type StorageLike,
} from '../../session/storage-slot.ts';
import { invalidMessageBody } from './chat-commands.ts';
import { chatUnsentKey, sessionGeneration } from '../../session/token.ts';

/** How the server answered a send: took it, refused it, or gave no answer. */
export type Sent = 'taken' | 'refused' | 'unanswered';

/** An unsent message and which chat command sends it. */
export interface Entry extends Unsent {
  readonly kind: 'direct' | 'group' | 'channel';
}

type StoredEntry = Omit<Entry, 'mentionRanges'> & { readonly mentionRanges?: unknown };

interface Kept {
  readonly version: 1;
  readonly owner: string;
  readonly entries: readonly StoredEntry[];
}

const STATES: ReadonlySet<unknown> = new Set(['sending', 'refused', 'unanswered']);

const isEntry = (value: unknown): value is StoredEntry =>
  isRecord(value) &&
  isOperationId(value['id']) &&
  typeof value['to'] === 'string' &&
  typeof value['body'] === 'string' &&
  STATES.has(value['state']) &&
  (value['parentId'] === undefined || typeof value['parentId'] === 'string') &&
  (value['mentions'] === undefined ||
    (Array.isArray(value['mentions']) &&
      value['mentions'].every((id) => typeof id === 'string'))) &&
  (value['kind'] === 'direct' || value['kind'] === 'group' || value['kind'] === 'channel');

const withState = (entry: Entry, state: Entry['state']): Entry => ({ ...entry, state });

function restoreEntry({ mentionRanges, ...entry }: StoredEntry): Entry {
  const restored = entry.state === 'sending' ? withState(entry, 'unanswered') : entry;
  if (mentionRanges === undefined) return restored;
  // A bad range must neither erase pending words nor trigger a guess from the text.
  const valid = (range: unknown): range is Omit<ChatBinding, 'name'> =>
    isRecord(range) &&
    typeof range['id'] === 'string' &&
    typeof range['start'] === 'number' &&
    typeof range['end'] === 'number' &&
    Number.isSafeInteger(range['start']) &&
    Number.isSafeInteger(range['end']) &&
    range['start'] >= 0 &&
    range['start'] < range['end'] &&
    range['end'] <= entry.body.length;
  const ranges =
    Array.isArray(mentionRanges) && mentionRanges.every((range) => valid(range))
      ? mentionRanges
      : [];
  return { ...restored, mentionRanges: ranges };
}

const isKept = (value: unknown): value is Kept =>
  isRecord(value) &&
  value['version'] === 1 &&
  typeof value['owner'] === 'string' &&
  Array.isArray(value['entries']) &&
  value['entries'].every(isEntry);

/** The mounted outboxes, by the tab's storage and then the sign-in. */
const shared = new WeakMap<StorageLike, Map<string, ChatOutbox>>();

function sharedIn(storage: StorageLike): Map<string, ChatOutbox> {
  const byOwner = shared.get(storage) ?? new Map<string, ChatOutbox>();
  shared.set(storage, byOwner);
  return byOwner;
}

export class ChatOutbox {
  /** The outbox every screen of this sign-in in this tab shares while one is mounted. */
  static for(owner: string, storage: StorageLike | null): ChatOutbox {
    if (storage === null) return new ChatOutbox(owner, null);
    const byOwner = sharedIn(storage);
    const outbox = byOwner.get(owner) ?? new ChatOutbox(owner, storage);
    byOwner.set(owner, outbox);
    return outbox;
  }

  readonly #owner: string;
  readonly #storage: StorageLike | null;
  readonly #slot: JsonSlot<Kept>;
  readonly #listeners = new Set<() => void>();
  #entries: readonly Entry[];
  #mounted = 0;

  constructor(owner: string, storage: StorageLike | null) {
    this.#owner = owner;
    this.#storage = storage;
    this.#slot = jsonSlot(storage, chatUnsentKey, isKept);
    const kept = this.#slot.read();
    this.#entries = kept?.owner === owner ? kept.entries.map(restoreEntry) : [];
  }

  snapshot = (): readonly Entry[] => this.#entries;
  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  /**
   * The screen holding this outbox mounted, and the tab's storage now this
   * sign-in's: another sign-in's kept words are cleared. The returned call unmounts it.
   */
  mount = (): (() => void) => {
    this.#mounted += 1;
    const byOwner = this.#storage === null ? undefined : sharedIn(this.#storage);
    if (byOwner !== undefined && !byOwner.has(this.#owner)) byOwner.set(this.#owner, this);
    this.#set(this.#entries);
    return () => {
      this.#mounted -= 1;
      // The last screen gone: the next one reads the tab's storage afresh.
      if (this.#mounted === 0 && byOwner?.get(this.#owner) === this) byOwner.delete(this.#owner);
    };
  };

  entry(id: string): Entry | undefined {
    return this.#entries.find((one) => one.id === id);
  }

  /** A new send's words, or a resend's, kept before its command leaves. */
  sending(entry: Entry): void {
    const others = this.#entries.filter((one) => one.id !== entry.id);
    this.#set([...others, withState(entry, 'sending')]);
  }

  /** The server's answer: taken lets the words go; anything else keeps them. */
  answered(id: string, sent: Sent): void {
    if (sent === 'taken') this.discard(id);
    else this.#set(this.#entries.map((one) => (one.id === id ? withState(one, sent) : one)));
  }

  discard(id: string): void {
    this.#set(this.#entries.filter((one) => one.id !== id));
  }

  #set(entries: readonly Entry[]): void {
    this.#entries = entries;
    // Unmounted or its session ended: the storage is the next sign-in's, or nobody's.
    const writes = this.#mounted > 0 && this.#owner.endsWith(`:${String(sessionGeneration())}`);
    if (writes && entries.length === 0) this.#slot.remove();
    else if (writes) this.#slot.write({ version: 1, owner: this.#owner, entries });
    for (const listener of this.#listeners) listener();
  }
}

/** This sign-in's outbox and its entries; a change of `grantKey` starts from that sign-in's own. */
function useOutbox(
  grantKey: string,
  storage: StorageLike | null,
): readonly [ChatOutbox, readonly Entry[]] {
  const [held, setHeld] = useState(() => ChatOutbox.for(grantKey, storage));
  const [owner, setOwner] = useState(grantKey);
  let outbox = held;
  if (owner !== grantKey) {
    outbox = ChatOutbox.for(grantKey, storage);
    setOwner(grantKey);
    setHeld(outbox);
  }
  useEffect(() => outbox.mount(), [outbox]);
  const entries = useSyncExternalStore(outbox.subscribe, outbox.snapshot);
  return [outbox, entries];
}

// A different view may have lost the first answer. The entry remembers that across mounts.
function sentOf(entry: Entry, result: CallResult<unknown>): Sent {
  if (isUnavailable(result)) return 'unanswered';
  if (!isRefusal(result)) return 'taken';
  return entry.state === 'unanswered' && !invalidMessageBody(result) ? 'unanswered' : 'refused';
}

/** The conversations before the outbox takes their sends. */
export type Talk = Omit<TeamConversations, 'unsent' | 'onResend' | 'onDiscard'>;

/** A chat command sent under the operation id given. */
type Run = (
  name: 'chat.send_direct' | 'chat.send_group',
  body: Readonly<Record<string, unknown>>,
  options: { readonly operationId: string },
) => Promise<CallResult<unknown>>;

/** A send kept in the outbox before it leaves, under its own operation id, and let go once taken. */
function sendThrough(outbox: ChatOutbox, run: Run, entry: Entry): void {
  outbox.sending(entry);
  const options = { operationId: entry.id };
  const fields = {
    body: entry.body,
    ...(entry.mentions === undefined ? {} : { mentions: entry.mentions }),
    ...(entry.parentId === undefined ? {} : { parentId: entry.parentId }),
  };
  const sent =
    entry.kind === 'direct'
      ? run('chat.send_direct', { teammateId: entry.to, ...fields }, options)
      : run('chat.send_group', { conversationId: entry.to, ...fields }, options);
  void sent.then((answer) => outbox.answered(entry.id, sentOf(entry, answer)));
}

/** The conversations with every send going through this sign-in's outbox. */
export function useOutboxed(
  client: OperationsClient,
  grantKey: string,
  storage: StorageLike | null,
  run: Run,
): (talk: Talk | null) => TeamConversations | null {
  const [outbox, unsent] = useOutbox(grantKey, storage);
  const send = (kind: Entry['kind'], to: string, body: string): void => {
    sendThrough(outbox, run, { id: client.newOperationId(), kind, to, body, state: 'sending' });
  };
  return (talk) =>
    talk === null
      ? null
      : {
          ...talk,
          onSend: (person, body) => {
            send('direct', person, body);
          },
          onGroup: (action) => {
            if (action.do !== 'send') return talk.onGroup(action);
            send('group', action.id, action.body);
          },
          unsent,
          onResend: (id) => {
            const entry = outbox.entry(id);
            if (entry?.state === 'unanswered') sendThrough(outbox, run, entry);
          },
          onDiscard: (id) => {
            outbox.discard(id);
          },
        };
}

export function useChatOutbox(
  client: OperationsClient,
  grantKey: string,
  storage: StorageLike | null,
  run: Run,
) {
  const [outbox, unsent] = useOutbox(grantKey, storage);
  return {
    unsent,
    onSend: (
      kind: Entry['kind'],
      to: string,
      body: string,
      bindings: readonly ChatBinding[],
      parentId?: string,
    ) => {
      sendThrough(outbox, run, {
        id: client.newOperationId(),
        kind,
        to,
        body,
        mentions: [...new Set(bindings.map((token) => token.id))],
        mentionRanges: bindings.map(({ id, start, end }) => ({ id, start, end })),
        ...(parentId === undefined ? {} : { parentId }),
        state: 'sending',
      });
    },
    onResend: (id: string) => {
      const entry = outbox.entry(id);
      if (entry?.state === 'unanswered') sendThrough(outbox, run, entry);
    },
    onDiscard: (id: string) => outbox.discard(id),
  };
}
