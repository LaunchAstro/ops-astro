// SPDX-License-Identifier: AGPL-3.0-only
//
// A task's messages as the reader sees them (#4055): once the newest one on the
// tab showing is on screen in a window in front, `task.mark_read` says so, and
// the server closes the reader's own mentions up to it and moves their marker
// there (#4058), so the task leaves the sidebar. A tab shows one
// audience, so the mark names it; All names none. The answer changes nothing
// drawn here, and a failed mark is tried again at the next look, unsaid.

import type { RefObject } from 'react';
import { useSeen } from '@launchastro/ui';
import type { InternalCommentView } from '../../../../../packages/core-wire/src/index.ts';
import { taskMarkedRead } from '../../data/task-unread.ts';
import type { OperationsClient } from '../../operations/client.ts';
import type { ConversationTab } from './Perspectives.tsx';

/** What each client has already marked, so a reread that remounts the box marks nothing twice. */
const marked = new WeakMap<OperationsClient, Set<string>>();

function markedBy(client: OperationsClient): Set<string> {
  const held = marked.get(client) ?? new Set<string>();
  marked.set(client, held);
  return held;
}

/** The newest message the tab shows, by when it was posted. */
export function newestShown(
  comments: readonly InternalCommentView[],
  tab: ConversationTab,
): InternalCommentView | undefined {
  return comments
    .filter((comment) => tab === 'all' || comment.audience === tab)
    .toSorted((one, other) => Date.parse(one.posted_at) - Date.parse(other.posted_at))
    .at(-1);
}

interface Shown {
  readonly client: OperationsClient;
  readonly grantKey?: string | undefined;
  readonly recordId: string;
  readonly comments: readonly InternalCommentView[];
  readonly tab: ConversationTab;
  /** The message the page was opened at, where its address names one. */
  readonly linked?: { readonly id: string } | null | undefined;
}

/** Marks up to `message`, in `audience`, once it is seen on the tab showing. */
function useMark(
  section: RefObject<HTMLElement | null>,
  { client, grantKey, recordId, tab }: Shown,
  message: InternalCommentView | undefined,
  audience: ConversationTab,
): void {
  const receipt =
    message === undefined
      ? null
      : JSON.stringify([
          grantKey ?? null,
          recordId,
          tab,
          audience,
          message.id,
          message.posted_at,
          // An edit may mention the reader in a message they have seen (#4061).
          message.edited_at,
        ]);
  const done = receipt === null || markedBy(client).has(receipt);
  useSeen(section, message?.id ?? null, done ? null : receipt, async () => {
    if (message === undefined || receipt === null) return false;
    const answer = await client.mutate('task.mark_read', {
      recordId,
      upTo: message.posted_at,
      ...(audience === 'all' ? {} : { audience }),
    });
    const taken = 'value' in answer;
    if (taken) {
      markedBy(client).add(receipt);
      taskMarkedRead(client);
    }
    return taken;
  });
}

/**
 * The newest message the tab shows, and an older one the address names: whoever
 * a notification brought here reads that one and may never reach the newest.
 */
export function useCommentsSeen(section: RefObject<HTMLElement | null>, shown: Shown): void {
  const newest = newestShown(shown.comments, shown.tab);
  const linked = shown.comments.find(
    (comment) => comment.id === shown.linked?.id && comment.id !== newest?.id,
  );
  useMark(section, shown, newest, shown.tab);
  useMark(section, shown, linked, linked?.audience === 'client' ? 'client' : 'internal');
}
