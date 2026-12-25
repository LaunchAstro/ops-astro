// SPDX-License-Identifier: AGPL-3.0-only
import { useCallback, useState } from 'react';
import type { ChatConversationView } from '../../../../../packages/core-wire/src/index.ts';
import type { OperationsClient } from '../../operations/client.ts';

type Source = 'action' | { conversationId: string; joinedAt: string | null | undefined };
export type BeginNotice = (source: Source) => (because: string | null) => void;

interface Notice {
  readonly request: symbol;
  readonly joinedAt: string | null | undefined;
  readonly because: string | null;
}

const action = Symbol('action');
type NoticeKey = typeof action | string;
interface Feedback {
  readonly client: OperationsClient;
  readonly grantKey: string;
  readonly notices: ReadonlyMap<NoticeKey, Notice>;
}

/** Retire both pending and visible receipts when the reader leaves or rejoins. */
function retained(feedback: Feedback, conversations: readonly ChatConversationView[]) {
  const { notices } = feedback;
  if (notices.size === 0) return feedback;
  const kept = new Map(notices);
  for (const [id, notice] of notices) {
    if (id === action) continue;
    const view = conversations.find((one) => one.conversationId === id);
    if (!view || view.members.length === 0 || view.joinedAt !== notice.joinedAt) kept.delete(id);
  }
  return kept.size === notices.size ? feedback : { ...feedback, notices: kept };
}

/** Deliberate actions share one notice. A receipt replaces only its own conversation's notice. */
export function useChatNotice(
  client: OperationsClient,
  grantKey: string,
  conversations: readonly ChatConversationView[] = [],
) {
  const [feedback, setFeedback] = useState<Feedback>({ client, grantKey, notices: new Map() });
  const current = feedback.client === client && feedback.grantKey === grantKey;
  const next: Feedback = current
    ? retained(feedback, conversations)
    : { client, grantKey, notices: new Map() };
  if (next !== feedback) setFeedback(next);

  const begin = useCallback<BeginNotice>(
    (source) => {
      const key: NoticeKey = source === 'action' ? action : source.conversationId;
      const joinedAt = source === 'action' ? null : source.joinedAt;
      const request = Symbol('chat notice');
      setFeedback((was) => {
        if (was.client !== client || was.grantKey !== grantKey) return was;
        const notice = { request, joinedAt, because: null };
        const notices = new Map<NoticeKey, Notice>([...was.notices, [key, notice]]);
        return { ...was, notices };
      });
      return (because) => {
        setFeedback((was) => {
          if (was.notices.get(key)?.request !== request) return was;
          const notices = new Map(was.notices);
          if (because === null) notices.delete(key);
          else notices.set(key, { request, joinedAt, because });
          return { ...was, notices };
        });
      };
    },
    [client, grantKey],
  );

  const messages: string[] = [];
  for (const [key, { because }] of next.notices) {
    if (because === null) continue;
    if (key === action) messages.unshift(because);
    else messages.push(because);
  }
  return [messages.length === 0 ? null : messages.join(' '), begin] as const;
}
