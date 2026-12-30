// SPDX-License-Identifier: AGPL-3.0-only
//
// What an open conversation and its thread are given. In a file of its own, as
// the page, the thread and what marks them seen all take it.

import type { ReadBoundary, TeamMessage } from '../state/team.ts';
import type { ChatComposerProps } from './ChatComposer.tsx';
import type { ChatTask } from './ChatMessages.tsx';
import type { ReactToMessage } from './ChatReactions.tsx';
import type { ReplyDrafts } from './chat-editor.ts';

export interface ChatThreadProps extends ChatComposerProps, ReadBoundary {
  readonly replyDrafts?: ReplyDrafts;
  readonly threadId?: string | null;
  readonly onThread?: (id: string | null) => void;
  readonly conversationId: string;
  readonly me: string;
  readonly messages: readonly TeamMessage[];
  readonly tasks: ReadonlyMap<string, ChatTask>;
  readonly target: string | null;
  readonly canSend: boolean;
  readonly onReact?: ReactToMessage | undefined;
  readonly reactionPending?: boolean;
  readonly onOpenTask: (key: string) => void;
  /** What seeing the newest message now marks; null while nothing can be marked. */
  readonly receipt?: string | null;
  /**
   * The newest message was seen: the conversation's own, or the thread's under this root; or
   * the older one named, which the address opened at.
   */
  readonly onSeen?: (threadId: string | null, messageId?: string) => void | Promise<boolean>;
}
