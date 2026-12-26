// SPDX-License-Identifier: AGPL-3.0-only
import type { ChatPageProps } from '@launchastro/ui';
import { createContext, useContext, useEffect, useMemo, useRef, useReducer } from 'react';
import type { ChatConversationView } from '../../../../../packages/core-wire/src/index.ts';
import { isRefusal, type OperationsClient } from '../../operations/client.ts';
import { describeFailure } from '../../records/submit.ts';
import type { Reaction } from './chat-messages.ts';
import { useChatList } from './chat-list.tsx';

type ChannelWrite = 'chat.start_group' | 'chat.join' | 'chat.rename_group' | 'chat.react';

type Feedback = { pending: boolean; because: string | null };
type Attempt = {
  intent: string;
  operation: { id: string; accepted: boolean };
  client?: OperationsClient;
  pending?: ReturnType<OperationsClient['mutate']>;
};

// The team read can remount the room on a client change. Keep IDs above that read.
export const RoomAttempts = createContext<Map<string, Attempt> | null>(null);

export function useAttempts(grantKey: string) {
  return useMemo(() => new Map<string, Attempt>(), [grantKey]);
}

export function membership(view?: ChatConversationView): string {
  return view ? JSON.stringify([view.conversationId, view.joinedAt]) : '';
}

// A transport change retires callbacks but preserves unanswered IDs for the same reader.
function useWriter(client: OperationsClient, grantKey: string, editing: boolean) {
  const attempts = useAttempts(grantKey);
  const rooms = useContext(RoomAttempts);
  const owner = useMemo(() => ({ active: true }), [client, attempts]);
  const list = useChatList();
  const feedback = useMemo(() => new Map<string, Feedback>(), [owner, editing]);
  const current = useRef({ owner, list, feedback });
  current.current = { owner, list, feedback };
  useEffect(() => {
    owner.active = true;
    return () => {
      owner.active = false;
    };
  }, [owner]);
  const live = (room: string) => {
    if (!owner.active || current.current.owner !== owner) return false;
    const latest = current.current.list;
    if (!room || !latest) return true;
    const listed = latest.listed;
    return (
      listed !== null &&
      listed !== 'none' &&
      listed.some((one) => membership(one) === room && one.members.length > 0)
    );
  };
  return { attempts, rooms, live, feedback, current };
}

function begin(
  attempts: Map<string, Attempt>,
  client: OperationsClient,
  room: string,
  name: ChannelWrite,
  body: Readonly<Record<string, unknown>>,
  slot?: string,
) {
  const intent = JSON.stringify([name, body]);
  const key = JSON.stringify([room, slot ?? intent]);
  const previous = attempts.get(key);
  const retry = previous?.intent === intent && !previous.operation.accepted ? previous : undefined;
  const operation = retry?.operation ?? { id: client.newOperationId(), accepted: false };
  const inFlight = retry?.client === client ? retry.pending : undefined;
  const pending = inFlight ?? client.mutate(name, body, { operationId: operation.id });
  const attempt = { intent, operation, pending, client };
  attempts.set(key, attempt);
  return { key, attempt, shared: inFlight !== undefined };
}

// A replacement client can retry the same operation before the original answer arrives.
// Acknowledge that ID, but only its latest attempt owns the slot and feedback. A refusal is an
// answer, so its ID goes too and the same action again is judged afresh (the register replays a
// known ID's refusal); only a lost answer keeps its ID, so nothing is posted twice.
function settle(
  attempts: Map<string, Attempt>,
  key: string,
  attempt: Attempt,
  answer: { readonly saved: boolean; readonly refused: boolean },
) {
  const { operation, intent } = attempt;
  if (answer.saved) operation.accepted = true;
  if (attempts.get(key) !== attempt) return false;
  if (operation.accepted || answer.refused) attempts.delete(key);
  else attempts.set(key, { intent, operation });
  return true;
}

/** Each room keeps its own pending action and refusal across navigation. */
export function useChannelWrite(
  client: OperationsClient,
  grantKey: string,
  view?: ChatConversationView,
  editing = false,
) {
  const writer = useWriter(client, grantKey, editing);
  const { live, feedback, current } = writer;
  const attempts = view ? (writer.rooms ?? writer.attempts) : writer.attempts;
  const room = membership(view);
  const [, redraw] = useReducer((n: number) => n + 1, 0);
  const run = async (
    name: ChannelWrite,
    body: Readonly<Record<string, unknown>>,
    done: (id: string) => void,
    slot?: string,
  ): Promise<void> => {
    if (feedback.get(room)?.pending || current.current.feedback !== feedback || !live(room)) return;
    const { key, attempt, shared } = begin(attempts, client, room, name, body, slot);
    feedback.set(room, { pending: true, because: null });
    redraw();
    const answer = await attempt.pending;
    const latest = settle(attempts, key, attempt, {
      saved: 'value' in answer,
      refused: isRefusal(answer),
    });
    if (latest) feedback.delete(room);
    if (!live(room)) return;
    // Read once per commit, even if a newer edit now owns the feedback.
    if ('value' in answer && !shared) current.current.list?.reload();
    if (!latest || current.current.feedback !== feedback) return;
    if (!('value' in answer))
      feedback.set(room, { pending: false, because: describeFailure(answer) });
    redraw();
    if ('value' in answer) done(answer.value.recordId);
  };
  const state = feedback.get(room);
  return { pending: state?.pending ?? false, because: state?.because ?? null, run };
}

/** A reaction changes only its conversation's messages, so only that conversation is read again. */
export function reactionProps(
  write: ReturnType<typeof useChannelWrite>,
  canSend: boolean,
  reread: (reaction: Reaction) => void,
): Pick<ChatPageProps, 'onReact' | 'reactionPending'> {
  return {
    reactionPending: write.pending,
    onReact: canSend
      ? (messageId, emoji, present) => {
          void write.run(
            'chat.react',
            { messageId, emoji, present },
            () => reread({ messageId, emoji, present }),
            `reaction:${messageId}:${emoji}`,
          );
        }
      : undefined,
  };
}
