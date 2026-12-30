// SPDX-License-Identifier: AGPL-3.0-only
//
// The team conversation reads' answers (C71-D), beside `views.ts`. Every
// conversation and message here is one the reader is a member of: the server
// filters by membership inside the query, so nothing is withheld in a count.

/** One of the reader's conversations, with its unread derived from their own marker. */
export interface ChatConversationView {
  readonly conversationId: string;
  readonly kind: 'direct' | 'group' | 'channel';
  readonly about?: string | null;
  readonly creatorId?: string | null;
  readonly createdAt?: string | null;
  /** A group's name; null on a direct conversation, which is named by its other member. */
  readonly name: string | null;
  /** Every current member's person id, the reader included. */
  readonly members: readonly string[];
  /**
   * When the reader's own current membership began (their member row, never
   * another's), so a group rejoined reads later; null once they have left.
   */
  readonly joinedAt: string | null;
  /** Where the reader's own marker sits; null before they have read any of it. */
  readonly lastRead: string | null;
  readonly lastMessageAt: string | null;
  /** Others' messages after the reader's marker. */
  readonly unread: number;
  /**
   * The reader's open mentions here, as their Notifications count them (#4057), a closed
   * thread's included; absent from a server older than this.
   */
  readonly mentions?: number;
  /**
   * Whether the reader may rename this group and change its members now: in it, and its
   * creator or a holder of `chat:manage`. Always false on a direct conversation.
   */
  readonly canManage: boolean;
}

export interface ChatConversationsResult {
  readonly ok: true;
  readonly conversations: readonly ChatConversationView[];
}

/** Discoverable metadata, without a channel's messages or member identities. */
export interface ChatChannelView {
  readonly conversationId: string;
  readonly name: string;
  readonly about: string | null;
  readonly memberCount: number;
  readonly joined: boolean;
}

export interface ChatChannelsResult {
  readonly ok: true;
  readonly channels: readonly ChatChannelView[];
}

/** One message: a comment on the one comment record, as its conversation's member reads it. */
export interface ChatMessageView {
  readonly parentId?: string | null;
  readonly id: string;
  /** The author's person id. */
  readonly authorId: string;
  readonly author: string;
  readonly at: string;
  readonly body: string;
  readonly reactions?: readonly {
    readonly emoji: string;
    readonly count: number;
    readonly mine: boolean;
  }[];
}

export interface ChatMessagesResult {
  readonly ok: true;
  readonly conversationId: string;
  readonly lastRead: string | null;
  /** Oldest first, from when the reader joined to when they left. */
  readonly messages: readonly ChatMessageView[];
}

/** A team conversation an inbox item is about (C71): a group's name, null on a direct one. */
export interface InboxConversation {
  readonly conversationId: string;
  readonly kind: 'direct' | 'group' | 'channel';
  readonly name: string | null;
}
