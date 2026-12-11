// SPDX-License-Identifier: AGPL-3.0-only
import { createContext, useContext, useRef, type ReactNode } from 'react';
import type { ChatConversationsResult } from '../../../../../packages/core-wire/src/index.ts';
import { useRead, type UseReadLive } from '../../data/use-read.ts';
import { hubOf } from '../../data/live.ts';
import { BOARD } from '../../data/board-live.ts';
import type { OperationsClient } from '../../operations/client.ts';

type Listed = ChatConversationsResult['conversations'] | 'none' | null;
type SharedList = UseReadLive<ChatConversationsResult> & { readonly listed: Listed };
const ChatList = createContext<SharedList | null>(null);
export const useChatList = () => useContext(ChatList);

export function ChatListProvider(props: {
  readonly client: OperationsClient;
  readonly grantKey: string;
  readonly children: ReactNode;
}) {
  const read = useRead<ChatConversationsResult>({
    grantKey: props.grantKey,
    run: () => props.client.read<ChatConversationsResult>('chat.conversations', {}),
    deps: [props.client],
    live: { hub: hubOf(props.client), topic: () => BOARD },
  });
  const held = useRef<{ client: OperationsClient; grantKey: string; listed: Listed }>({
    client: props.client,
    grantKey: props.grantKey,
    listed: null,
  });
  if (held.current.client !== props.client || held.current.grantKey !== props.grantKey)
    held.current = { client: props.client, grantKey: props.grantKey, listed: null };
  const state = read.state;
  if (state.outcome === 'ready' || state.outcome === 'empty')
    held.current.listed = state.value.conversations;
  else if (state.outcome === 'denied') held.current.listed = 'none';
  else if (state.outcome === 'loading' && state.previous !== null)
    held.current.listed = state.previous.conversations;
  return <ChatList value={{ ...read, listed: held.current.listed }}>{props.children}</ChatList>;
}
