// SPDX-License-Identifier: AGPL-3.0-only
import type { TeamConversations } from '@launchastro/ui';
import type {
  ChatConversationView,
  ChatConversationsResult,
  ChatMessagesResult,
} from '../../../../../packages/core-wire/src/index.ts';
import { hubOf } from '../../data/live.ts';
import { tabRollupFloor } from '../../data/rollup-floor.ts';
import { isRefusal, isUnavailable, type OperationsClient } from '../../operations/client.ts';

const FOLLOWED = 16;

export interface Reaction {
  readonly messageId: string;
  readonly emoji: string;
  readonly present: boolean;
}

interface Pending {
  checkList: boolean;
  again: boolean;
  reaction?: Reaction;
}

function reflects(held: Kept | null, change: Reaction): boolean {
  const message = held?.messages.find((one) => one.id === change.messageId);
  if (!message) return false;
  const mine = message.reactions?.find((one) => one.emoji === change.emoji)?.mine ?? false;
  return mine === change.present;
}

/** Null until the list answers. An outage retains the last answer, a refusal gives 'none'. */
export type Listed = ChatConversationsResult['conversations'] | 'none' | null;
type OpenConversation =
  NonNullable<TeamConversations['asked']> | { readonly conversationId: string };
type Kept = ChatMessagesResult & { readonly departed: boolean; readonly joinedAt: string | null };
// Missing means pending, null means refused. Only an unavailable first read needs a retry.
export type Held = Readonly<Record<string, Kept | 'unavailable' | null | undefined>>;

/** The server withholds the members of a group the reader has left. */
export const departed = (view: ChatConversationView): boolean => view.members.length === 0;

export const timeOf = (iso: string | null | undefined): number | null =>
  iso === null || iso === undefined ? null : Date.parse(iso);

export function stale(view: ChatConversationView, held: Kept | null | undefined): boolean {
  if (held === null || held === undefined) return true;
  return (
    departed(view) !== held.departed ||
    view.joinedAt !== held.joinedAt ||
    timeOf(view.lastMessageAt) !== timeOf(held.messages.at(-1)?.at)
  );
}

/** Either read can bring the newer marker. It only moves forward within one membership. */
export function readMarker(view: ChatConversationView, held: Kept): string | null {
  if (view.joinedAt !== held.joinedAt) return view.lastRead;
  return (timeOf(view.lastRead) ?? -Infinity) > (timeOf(held.lastRead) ?? -Infinity)
    ? view.lastRead
    : held.lastRead;
}

function matches(view: ChatConversationView, which: OpenConversation): boolean {
  if ('conversationId' in which) return view.conversationId === which.conversationId;
  if (which.kind === 'person') return view.kind === 'direct' && view.members.includes(which.id);
  return view.kind !== 'direct' && view.conversationId === which.id;
}

const recent = (view: ChatConversationView): number => timeOf(view.lastMessageAt) || 0;

/** One reader's message histories and live topics, shared by Team and Chat while mounted. */
export class ChatMessages {
  readonly #client: OperationsClient;
  readonly #reload: () => void;
  readonly #listeners = new Set<() => void>();
  readonly #open = new Set<{ which: OpenConversation }>();
  readonly #topics = new Map<string, () => void>();
  readonly #pending = new Map<string, Pending>();
  #floor: (() => void) | undefined;
  #list: Listed = null;
  #held: Held = {};

  constructor(client: OperationsClient, reload: () => void) {
    this.#client = client;
    this.#reload = reload;
  }

  readonly snapshot = (): Held => this.#held;

  readonly subscribe = (notify: () => void): (() => void) => {
    this.#listeners.add(notify);
    if (this.#listeners.size === 1) this.#syncList();
    return () => {
      this.#listeners.delete(notify);
      if (this.#listeners.size === 0) {
        this.#syncTopics();
        this.#pending.clear();
        this.#held = {};
      }
    };
  };

  listed(list: Listed): void {
    if (this.#list === list) return;
    const before = new Map(this.#views().map((view) => [view.conversationId, view]));
    this.#list = list;
    // A late answer belongs to the membership that requested it.
    const retained = new Set<string>();
    for (const view of this.#views()) {
      const old = before.get(view.conversationId);
      if (old && old.joinedAt === view.joinedAt && departed(old) === departed(view))
        retained.add(view.conversationId);
    }
    for (const id of this.#pending.keys()) if (!retained.has(id)) this.#pending.delete(id);
    if (Object.keys(this.#held).some((id) => !retained.has(id)))
      this.#publish(
        Object.fromEntries(Object.entries(this.#held).filter(([id]) => retained.has(id))),
      );
    if (this.#listeners.size > 0) this.#syncList();
  }

  #hasHistory(id: string): boolean {
    const held = this.#held[id];
    return held !== undefined && held !== null && held !== 'unavailable';
  }

  /** Team waits for histories before choosing. Only rooms already cached at mount
   * can have missed changes before the panel opened. */
  panelFollow(): NonNullable<TeamConversations['follow']> {
    const cached = new Set(Object.keys(this.#held).filter((id) => this.#hasHistory(id)));
    return (which, refresh) => this.follow(which, refresh, cached);
  }

  /** An edit or reaction missed while away does not move the list's last message time. */
  readonly follow = (
    which: OpenConversation,
    refresh = true,
    cached?: ReadonlySet<string>,
  ): (() => void) => {
    const entry = { which };
    const view = this.#views().find((one) => matches(one, which));
    const id = view?.conversationId;
    const missed = id && cached?.has(id) && !this.#topics.has(id);
    this.#open.add(entry);
    this.#syncTopics();
    if ((refresh || missed) && view && !departed(view) && id && this.#hasHistory(id))
      this.#refresh(id);
    return () => {
      this.#open.delete(entry);
      this.#syncTopics();
    };
  };

  #views(): readonly ChatConversationView[] {
    return this.#list === null || this.#list === 'none' ? [] : this.#list;
  }

  #syncList(): void {
    const views = this.#views();
    this.#syncTopics();
    for (const view of views) {
      const id = view.conversationId;
      const history = this.#held[id];
      if (history !== 'unavailable' && !stale(view, history)) continue;
      const pending = this.#pending.get(id);
      // The board and conversation can signal the same write. Let the in-flight
      // answer cover both, then ask again only if the list still shows a gap.
      if (pending) pending.checkList = true;
      else this.reread(id);
    }
  }

  #syncTopics(): void {
    const open = [...this.#open];
    const priority = (view: ChatConversationView): number =>
      departed(view) ? -1 : Number(open.some(({ which }) => matches(view, which)));
    const wanted = new Set(
      this.#views()
        .toSorted((a, b) => priority(b) - priority(a) || recent(b) - recent(a))
        .slice(0, this.#listeners.size === 0 ? 0 : FOLLOWED)
        .map((one) => one.conversationId),
    );
    for (const [id, stop] of this.#topics) {
      if (wanted.has(id)) continue;
      stop();
      this.#topics.delete(id);
    }
    for (const id of wanted) {
      if (this.#topics.has(id)) continue;
      const stop = hubOf(this.#client).follow(
        `conversation:${id}`,
        (change) => {
          if (change === 'closed') this.#reload();
          else this.reread(id);
        },
        { floor: false },
      );
      this.#topics.set(id, stop);
    }
    // A room switch must not postpone the next reaction refresh.
    if (wanted.size === 0) {
      this.#floor?.();
      this.#floor = undefined;
    } else {
      this.#floor ??= tabRollupFloor().follow(() => {
        for (const id of this.#topics.keys()) this.#refresh(id);
      });
    }
  }

  // Selection and the visible floor must still catch up if an earlier read stalls.
  // Its eventual answer no longer owns the pending request.
  #refresh(id: string): void {
    this.#pending.delete(id);
    this.reread(id);
  }

  readonly reread = (id: string, reaction?: Reaction): void => {
    if (this.#listeners.size === 0 || document.visibilityState !== 'visible') return;
    const view = this.#views().find((one) => one.conversationId === id);
    if (!view) return;
    const pending = this.#pending.get(id);
    if (pending) {
      // A command answer tells us exactly what to check. A later signal has no
      // version, so even a burst of signals owes one read after this one.
      if (reaction && !pending.reaction) pending.reaction = reaction;
      else pending.again = true;
      return;
    }
    const request: Pending = { checkList: false, again: false };
    this.#pending.set(id, request);
    if (this.#held[id] === 'unavailable') this.#publish({ ...this.#held, [id]: undefined });
    void this.#client
      .read<ChatMessagesResult>('chat.messages', { conversationId: id })
      .then((answer) => {
        if (this.#pending.get(id) !== request) return answer;
        this.#pending.delete(id);
        const read = 'value' in answer ? answer.value : undefined;
        const kept =
          read !== undefined && Array.isArray(read.messages)
            ? { ...read, departed: departed(view), joinedAt: view.joinedAt }
            : null;
        const latest = this.#views().find((one) => one.conversationId === id);
        const gap = request.checkList && kept && latest && stale(latest, kept);
        const missed = request.reaction && !reflects(kept, request.reaction);
        if (isRefusal(answer)) this.#publish({ ...this.#held, [id]: null });
        if (isUnavailable(answer) && this.#held[id] === undefined)
          this.#publish({ ...this.#held, [id]: 'unavailable' });
        if (request.again || missed || gap) this.reread(id);
        else if (read !== undefined) this.#publish({ ...this.#held, [id]: kept });
        return answer;
      });
  };

  #publish(held: Held): void {
    this.#held = held;
    for (const notify of this.#listeners) notify();
  }
}
