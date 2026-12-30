// SPDX-License-Identifier: AGPL-3.0-only
//
// `task.unread`'s answer (#4058), beside `views.ts`. Every task here is one the
// reader is part of and can read now, and something waits there.

export interface UnreadTaskView {
  readonly recordId: string;
  readonly key: string;
  readonly title: string | null;
  /** Others' messages the reader has not seen. */
  readonly unread: number;
  /** The reader's open mentions there, as their Notifications count them. */
  readonly mentions: number;
  /** The first message that waits, which a link opens. */
  readonly firstMessageId: string;
}

export interface UnreadTasksResult {
  readonly ok: true;
  /**
   * Newest first, every one of them: whoever draws a few says how many more there are.
   * Not `tasks`, the key by which a caller knows the board's answer.
   */
  readonly unreadTasks: readonly UnreadTaskView[];
}
