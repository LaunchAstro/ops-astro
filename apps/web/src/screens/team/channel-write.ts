// SPDX-License-Identifier: AGPL-3.0-only
import { useEffect, useMemo, useRef, useState } from 'react';
import { type OperationsClient } from '../../operations/client.ts';
import { describeFailure } from '../../records/submit.ts';
import { useChatList } from './chat-list.tsx';

type ChannelWrite = 'chat.start_group' | 'chat.join' | 'chat.rename_group';

/** Dialog writes retain their intent id across an unanswered retry and retire on a reader change. */
export function useChannelWrite(client: OperationsClient, grantKey: string) {
  const list = useChatList();
  const attempts = useMemo(() => new Map<string, string>(), [grantKey]);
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
  ): Promise<void> => {
    if (owner.busy) return;
    const intent = JSON.stringify([name, body]);
    const operationId = owner.attempts.get(intent) ?? client.newOperationId();
    owner.attempts.set(intent, operationId);
    owner.busy = true;
    setState({ owner, pending: true, because: null });
    const answer = await client.mutate(name, body, { operationId });
    owner.busy = false;
    if (!owner.active || current.current !== owner) return;
    setState({ owner, pending: false, because: describeFailure(answer) });
    if ('value' in answer) {
      owner.attempts.delete(intent);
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
