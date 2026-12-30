// SPDX-License-Identifier: AGPL-3.0-only
//
// What the Chat page and its open thread mark once it was seen (#4055).

import type { RefObject } from 'react';
import type { TeamMessage } from '../state/team.ts';
import type { ChatThreadProps } from './chat-thread-props.ts';
import { useSeen } from './use-seen.ts';

/**
 * Marks these messages by the newest once it is seen, and an older one the
 * address names once that is: whoever a notification brought here reads that
 * message and may never scroll to the newest (#4055).
 */
export function useMessagesSeen(
  host: RefObject<HTMLElement | null>,
  props: ChatThreadProps,
  messages: readonly TeamMessage[],
  threadId: string | null,
): () => boolean {
  const newest = messages.at(-1);
  const linked = messages.find(
    (one) => one.id === props.target && one.id !== threadId && one.id !== newest?.id,
  );
  const receiptOf = (one: TeamMessage | undefined): string | null =>
    one === undefined || (props.receipt ?? null) === null ? null : JSON.stringify([one.id, one.at]);
  const lookLinked = useSeen(host, linked?.id ?? null, receiptOf(linked), () =>
    props.onSeen?.(threadId, linked?.id),
  );
  const look = useSeen(
    host,
    newest?.id ?? null,
    threadId === null ? (props.receipt ?? null) : receiptOf(newest),
    () => props.onSeen?.(threadId),
  );
  return () => {
    lookLinked();
    return look();
  };
}
