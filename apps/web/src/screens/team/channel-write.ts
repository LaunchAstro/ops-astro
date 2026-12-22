// SPDX-License-Identifier: AGPL-3.0-only
import type { ChatPageProps } from '@launchastro/ui';
import { useEffect, useMemo, useRef, useState } from 'react';
import { type OperationsClient } from '../../operations/client.ts';
import { describeFailure } from '../../records/submit.ts';
import type { Reaction } from './chat-messages.ts';
import { useChatList } from './chat-list.tsx';

type ChannelWrite = 'chat.start_group' | 'chat.join' | 'chat.rename_group' | 'chat.react';

/** Dialog writes retain their intent id across an unanswered retry and retire on a reader change. */
export function useChannelWrite(client: OperationsClient, grantKey: string) {
  const list = useChatList();
  const attempts = useMemo(() => new Map<string, { intent: string; id: string }>(), [grantKey]);
  const owner = useMemo(
    () => ({ client, grantKey, active: true, busy: false, attempts }),
    [client, grantKey, attempts],
  );
  const current = useRef(owner);
  current.current = owner;
  const [state, setState] = useState({ owner, pending: false, because: null as string | null });
  useEffect(() => {
    owner.active = true;
    return () => {
      owner.active = false;
    };
  }, [owner]);
  const run = async (
    name: ChannelWrite,
    body: Readonly<Record<string, unknown>>,
    done: (id: string) => void,
    slot?: string,
  ): Promise<void> => {
    if (owner.busy) return;
    const intent = JSON.stringify([name, body]);
    const key = slot ?? intent;
    const previous = owner.attempts.get(key);
    const operationId = previous?.intent === intent ? previous.id : client.newOperationId();
    owner.attempts.set(key, { intent, id: operationId });
    owner.busy = true;
    setState({ owner, pending: true, because: null });
    const answer = await client.mutate(name, body, { operationId });
    owner.busy = false;
    if (!owner.active || current.current !== owner) return;
    setState({ owner, pending: false, because: describeFailure(answer) });
    if ('value' in answer) {
      owner.attempts.delete(key);
      list?.reload();
      done(answer.value.recordId);
    }
  };
  return {
    pending: state.owner === owner && state.pending,
    because: state.owner === owner ? state.because : null,
    run,
  };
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
