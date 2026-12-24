// SPDX-License-Identifier: AGPL-3.0-only
import type { Readable } from '@launchastro/ui';
import type {
  ChatConversationView,
  ChatMessagesResult,
} from '../../../../../packages/core-wire/src/index.ts';

type Messages = ChatMessagesResult['messages'];

interface Progress {
  readonly marker: number | null;
  readonly size: number;
  readonly unread: number;
  readonly readAtMarker: ReadonlySet<string>;
}

export interface Kept extends ChatMessagesResult {
  readonly departed: boolean;
  readonly joinedAt: string | null;
  readonly reader: string | undefined;
  readonly view: ChatConversationView;
  readonly progress: Progress | undefined;
  readonly status: 'confirmed' | 'missing' | 'unresolved';
}

/** The server withholds the members of a group the reader has left. */
export const departed = (view: ChatConversationView): boolean => view.members.length === 0;

export const timeOf = (iso: string | null | undefined): number | null =>
  iso === null || iso === undefined ? null : Date.parse(iso);

export function stale(view: ChatConversationView, held: Kept | null | undefined): boolean {
  if (!held) return true;
  return (
    departed(view) !== held.departed ||
    view.joinedAt !== held.joinedAt ||
    timeOf(view.lastMessageAt) !== timeOf(held.messages.at(-1)?.at)
  );
}

/** Even on the first fetch a growing count needs at least the old tail and the append. */
export function stillMissing(
  asked: ChatConversationView,
  view: ChatConversationView,
  held: Kept,
): boolean {
  if (stale(view, held) || held.status === 'missing') return true;
  const increase = view.unread - asked.unread;
  const end = timeOf(view.lastMessageAt);
  if (increase <= 0 || end === null || end !== timeOf(asked.lastMessageAt)) return false;
  const atEnd = held.messages.filter((message) => timeOf(message.at) === end);
  return atEnd.length <= increase || !held.progress;
}

/** A six-digit time reports the size of the whole visible millisecond on every row. */
function complete(messages: Messages): boolean {
  const ids = new Set<string>();
  let start = 0;
  for (const [index, message] of messages.entries()) {
    if (ids.has(message.id)) return false;
    ids.add(message.id);
    const next = messages[index + 1];
    if (next?.at === message.at) continue;
    if (next && Date.parse(next.at) <= Date.parse(message.at)) return false;
    const digits = /\.\d{3}(\d{3})Z$/u.exec(message.at)?.[1];
    if (index - start + 1 !== Number(digits ?? 1)) return false;
    start = index + 1;
  }
  return true;
}

/** The list counts incoming messages only. A send covers the prefix through itself. */
function resolve(view: ChatConversationView, messages: Messages, me: string): Progress | undefined {
  const { unread } = view;
  const marker = timeOf(view.lastRead) ?? -Infinity;
  const tied: string[] = [];
  let later = 0;
  let sentThrough = 0;
  for (const message of messages) {
    const at = Date.parse(message.at);
    if (at < marker) continue;
    if (message.authorId === me) {
      if (at > marker) return;
      sentThrough = tied.length;
    } else if (at === marker) tied.push(message.id);
    else later += 1;
  }
  // Older active views with no join stamp can still mark strictly later messages.
  if (timeOf(view.joinedAt) === null && unread !== later) return;
  const read = tied.length - (unread - later);
  if (!Number.isInteger(unread) || read < sentThrough || read > tied.length) return;
  return {
    marker: timeOf(view.lastRead),
    size: messages.length,
    unread,
    readAtMarker: new Set(tied.slice(0, read)),
  };
}

function latest(a: string | null, b: string | null): string | null {
  return (timeOf(a) ?? -Infinity) > (timeOf(b) ?? -Infinity) ? a : b;
}

function prefix(previous: Kept | undefined, messages: Messages, me: string | undefined) {
  if (!previous?.progress || previous.reader !== me) return;
  if (previous.messages === messages) return previous.progress;
  const { size } = previous.progress;
  if (messages.length < size) return;
  for (let i = 0; i < size; i += 1) {
    if (previous.messages[i]?.id !== messages[i]?.id) return;
  }
  return previous.progress;
}

// The two reads can arrive in either order. Never slide the old unread suffix along
// a longer tie, or apply a larger count to a cached tail that was already read.
export function keepHistory(
  view: ChatConversationView,
  read: ChatMessagesResult,
  reader: string | undefined,
  previous?: Kept,
): Kept {
  // Unrelated board updates should not rescan every message in every room.
  if (
    previous === read &&
    previous.reader === reader &&
    previous.view.unread === view.unread &&
    previous.view.lastRead === view.lastRead &&
    previous.view.lastMessageAt === view.lastMessageAt &&
    reader &&
    view.members.includes(reader) &&
    previous.view.members.includes(reader)
  )
    return previous;
  const left = departed(view);
  const since = timeOf(view.joinedAt) ?? -Infinity;
  const messages =
    left || previous === read
      ? read.messages
      : read.messages.filter((one) => Date.parse(one.at) >= since);
  const lastRead = latest(view.lastRead, latest(read.lastRead, previous?.lastRead ?? null));

  const held: Kept = {
    ...read,
    messages,
    lastRead,
    reader,
    view,
    progress: prefix(previous, messages, reader),
    departed: left,
    joinedAt: view.joinedAt,
    status: 'unresolved',
  };
  return reconcile(held);
}

function reconcile(held: Kept): Kept {
  const { view, reader, messages, lastRead, progress: before } = held;
  if (
    !reader ||
    !view.members.includes(reader) ||
    stale(view, held) ||
    timeOf(view.lastRead) !== timeOf(lastRead)
  )
    return held;

  const sameMarker = before?.marker === timeOf(lastRead);
  if (before && timeOf(messages[before.size - 1]?.at) === timeOf(view.lastMessageAt)) {
    const suffix = messages.slice(before.size);
    const appended = suffix.filter((one) => one.authorId !== reader).length;
    const expected = before.unread + appended;
    if (view.unread > expected) return { ...held, status: 'missing' };
    if (
      sameMarker &&
      appended === suffix.length &&
      view.unread < expected &&
      view.unread >= before.unread
    )
      return held;
  }
  if (!complete(messages)) return held;
  const next = resolve(view, messages, reader);
  if (!next && before && messages.slice(before.size).some((one) => one.authorId === reader))
    return { ...held, progress: undefined };
  if (!next || (sameMarker && before && next.readAtMarker.size < before.readAtMarker.size))
    return held;
  return { ...held, progress: next, status: 'confirmed' };
}

export function readable(view: ChatConversationView, held: Kept, me: string): Readable {
  if (held.departed) {
    const messages = stale(view, held) ? [] : held.messages;
    return { messages, lastRead: messages.at(-1)?.at ?? null };
  }
  // The directory can arrive after the history, just as Team chooses its first room.
  const current =
    held.reader === me && held.view === view ? held : keepHistory(view, held, me, held);
  return {
    messages: current.messages,
    lastRead: current.lastRead,
    readAtMarker:
      timeOf(current.joinedAt) !== null && current.progress?.marker === timeOf(current.lastRead)
        ? current.progress.readAtMarker
        : undefined,
    canMarkRead: current.status === 'confirmed',
  };
}
