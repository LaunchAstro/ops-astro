// SPDX-License-Identifier: AGPL-3.0-only
//
// The Team panel's model (MP-7-10): the people a staff member works with and
// whether each of them is in.
//
// Availability is only ever what a person set for themselves, with their
// reason. Nothing here derives it from activity or time: there is no online,
// idle or offline state (CS-7.27, FA-DOCK-75).

export interface Availability {
  /** The person's own words for why they are not in; null when they gave none. */
  readonly reason: string | null;
}

export interface Teammate {
  readonly personId: string;
  readonly name: string;
  /** The short name under the face. */
  readonly short: string;
  /** Set by the person themselves; null is in. */
  readonly away: Availability | null;
}

/** What the person asks the `availability set` command for. It names nobody: it is always the caller. */
export type AvailabilityChange =
  { readonly away: true; readonly reason: string } | { readonly away: false };

/** Everyone in the strip: the reader's teammates, never the reader. */
export function teammatesOf(people: readonly Teammate[], me: string): readonly Teammate[] {
  return people.filter((person) => person.personId !== me);
}

/**
 * One message of a team conversation: a comment on the one comment record
 * (MP-4-5) whose audience is the conversation's members. There is no message
 * store beside it (RA-12); the panel draws what the comment read returns.
 */
export interface TeamMessage {
  readonly parentId?: string | null;
  readonly id: string;
  readonly authorId: string;
  readonly author: string;
  /** ISO time the comment was made. */
  readonly at: string;
  readonly body: string;
  readonly reactions?: readonly {
    readonly emoji: string;
    readonly count: number;
    readonly mine: boolean;
  }[];
}

export interface ReadBoundary {
  /** Incoming messages already read in the marker's millisecond, when known. */
  readonly readAtMarker?: ReadonlySet<string> | undefined;
  /** Where the reader's own read marker sits; null before they have read any of it. */
  readonly lastRead: string | null;
}

/** The complete visible history in server order, before separating roots and replies. */
export interface Readable extends ReadBoundary {
  /** False while the list and the visible history disagree. */
  readonly canMarkRead?: boolean;
  readonly messages: readonly TeamMessage[];
}

/** A direct conversation with one teammate (C71-D). */
export interface DirectThread extends Readable {
  /** The teammate's person id: a direct conversation is named by its other member. */
  readonly with: string;
}

/**
 * A group conversation the reader is a member of (C71-G). The comment read
 * returns only groups the reader belongs to, and only messages written while
 * they were a member: someone added later reads from joining, someone removed
 * reads nothing after it. The panel draws what it is given and nothing more.
 */
export interface GroupThread extends Readable {
  /** Older group-only callers omit the kind. */
  readonly kind?: 'group' | 'channel';
  readonly id: string;
  readonly name: string;
  /** Every member's person id, the reader included. Staff only: never a client or an agent. */
  readonly members: readonly string[];
  /** The server's word that the reader holds `chat:manage` on it: its creator, the owner or an administrator. */
  readonly canManage: boolean;
  /** The reader has left it: what they read while a member, with nothing to send or leave. */
  readonly left: boolean;
}

export interface ChatBinding {
  readonly id: string;
  readonly name: string;
  readonly start: number;
  readonly end: number;
}

/**
 * Words the server has not taken (#1339): on their way, refused, or sent with
 * no answer. They wait under their conversation, never as a message, until the
 * server takes them or the reader lets them go; the composer may hold them too.
 */
export interface Unsent {
  readonly parentId?: string;
  readonly id: string;
  /** The conversation's key, as `Conversation` takes it: a teammate's person id or a group's id. */
  readonly to: string;
  readonly body: string;
  readonly mentions?: readonly string[];
  /** Tab-local offsets in the sent body. Older entries have recipient IDs only. */
  readonly mentionRanges?: readonly Omit<ChatBinding, 'name'>[];
  readonly state: 'sending' | 'refused' | 'unanswered';
}

/** Either kind of conversation: the thread, the unread and the marker treat them alike. */
export type TeamConversation = DirectThread | GroupThread;

/**
 * What the reader asks of a group, one command each (agent parity rides on
 * them). `start` names the teammates chosen; the starter is a member by the
 * command. `read` moves only the reader's own marker.
 */
export type GroupAction =
  | {
      readonly do: 'start';
      readonly name: string;
      readonly members: readonly string[];
      readonly open?: boolean;
    }
  | { readonly do: 'rename'; readonly id: string; readonly name?: string; readonly about?: string }
  | {
      readonly do: 'members';
      readonly id: string;
      readonly add: readonly string[];
      readonly remove: readonly string[];
    }
  | { readonly do: 'leave'; readonly id: string }
  | { readonly do: 'read'; readonly id: string; readonly upTo: string }
  | { readonly do: 'send'; readonly id: string; readonly body: string };

export function isUnread(boundary: ReadBoundary, message: TeamMessage, me: string): boolean {
  if (message.authorId === me) return false;
  if (boundary.lastRead === null) return true;
  const at = Date.parse(message.at);
  const marker = Date.parse(boundary.lastRead);
  return at > marker || (at === marker && boundary.readAtMarker?.has(message.id) === false);
}

export function unreadOf(thread: TeamConversation, me: string): number {
  if ('left' in thread && thread.left) return 0;
  return thread.messages.filter((message) => isUnread(thread, message, me)).length;
}

/** The Team tab's one figure: every conversation's unread, uncapped. */
export function teamUnread(threads: readonly TeamConversation[], me: string): number {
  return threads.reduce((sum, thread) => sum + unreadOf(thread, me), 0);
}

/** Preserve the server's snapshot count in the timestamp, including for a final reply. */
export function newestAt(thread: TeamConversation): string | null {
  return thread.messages.at(-1)?.at ?? null;
}

export function readReceipt(thread: TeamConversation, me: string): string | null {
  return thread.canMarkRead === false || unreadOf(thread, me) === 0 ? null : newestAt(thread);
}

/**
 * What seeing this conversation's newest message marks (#4055), whether or not
 * anything is unread: a send moves the marker past a mention its sender never
 * saw, so the marker alone does not say what was shown. Null while it cannot be
 * marked, or where nothing has been said.
 */
export function shownReceipt(thread: TeamConversation): string | null {
  return thread.canMarkRead === false ? null : newestAt(thread);
}

/** The conversation the panel opens on: the first with anything unread (R36). */
export function openingThread(threads: readonly DirectThread[], me: string): string | null {
  return threads.find((thread) => unreadOf(thread, me) > 0)?.with ?? null;
}

/** The group the panel opens on when no direct conversation has anything unread. */
export function openingGroup(groups: readonly GroupThread[], me: string): string | null {
  return groups.find((group) => unreadOf(group, me) > 0)?.id ?? null;
}
