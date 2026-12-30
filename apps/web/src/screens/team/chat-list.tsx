// SPDX-License-Identifier: AGPL-3.0-only
import { createContext, useContext, useEffect, useMemo, useRef, type ReactNode } from 'react';
import type { ChatConversationsResult } from '../../../../../packages/core-wire/src/index.ts';
import { useRead, type UseReadLive } from '../../data/use-read.ts';
import { hubOf } from '../../data/live.ts';
import { BOARD } from '../../data/board-live.ts';
import { hearRead } from '../../data/read-elsewhere.ts';
import { conversationsRefusal, readConversations } from '../../data/dock-counts.ts';
import type { OperationsClient } from '../../operations/client.ts';
import { ChatDirectory } from './chat-directory.tsx';
import { ChatMessages, type Listed } from './chat-messages.ts';

type SharedList = UseReadLive<ChatConversationsResult> & {
  readonly listed: Listed;
  readonly messages: ChatMessages;
};
const ChatList = createContext<SharedList | null>(null);
export const useChatList = () => useContext(ChatList);

export function ChatListProvider(props: {
  readonly client: OperationsClient;
  readonly grantKey: string;
  readonly children: ReactNode;
}) {
  const opened = useRef<OperationsClient | null>(null);
  const read = useRead<ChatConversationsResult>({
    grantKey: props.grantKey,
    run: () => {
      // The dock's Team figure reads the same list: one ask between them. A list
      // opened after its owner was refused starts from that refusal (#2617);
      // only a reload asks again.
      const opening = opened.current !== props.client;
      opened.current = props.client;
      const refused = opening ? conversationsRefusal(props.client) : null;
      return refused === null ? readConversations(props.client, 'list') : Promise.resolve(refused);
    },
    deps: [props.client],
    breaks: (state) => state.outcome === 'denied',
    live: { hub: hubOf(props.client), topic: () => BOARD },
  });
  const { refresh } = read;
  useEffect(() => hearRead(refresh), [refresh]);
  const listed = useListed(props.client, props.grantKey, read);
  const messages = useMemo(
    () => new ChatMessages(props.client, read.reload),
    [props.client, props.grantKey, read.reload],
  );
  return (
    <ChatList value={{ ...read, listed, messages }}>
      <ChatDirectory client={props.client} grantKey={props.grantKey}>
        {props.children}
      </ChatDirectory>
    </ChatList>
  );
}

type HeldList = {
  client: OperationsClient;
  grantKey: string;
  listed: Listed;
  state: SharedList['state'];
  denials: number;
};

function useListed(
  client: OperationsClient,
  grantKey: string,
  read: UseReadLive<ChatConversationsResult>,
): Listed {
  const held = useRef<HeldList>({
    client,
    grantKey,
    listed: null,
    state: read.state,
    denials: read.breaks,
  });
  if (held.current.client !== client || held.current.grantKey !== grantKey)
    held.current = { client, grantKey, listed: null, state: read.state, denials: read.breaks };
  const state = read.state;
  const withdrawn = held.current.denials !== read.breaks;
  if (withdrawn) held.current.listed = 'none';
  if (!read.own || state.grantKey !== grantKey) held.current.listed = null;
  else if (state.outcome === 'ready' || state.outcome === 'empty') {
    // A late refusal can withdraw this already-published state between renders.
    if (!withdrawn && state !== held.current.state)
      held.current.listed = Array.isArray(state.value?.conversations)
        ? state.value.conversations
        : 'none';
  } else if (state.outcome === 'denied') held.current.listed = 'none';
  else if (
    state.outcome === 'loading' &&
    state.previous !== null &&
    !withdrawn &&
    held.current.listed !== 'none'
  )
    held.current.listed = Array.isArray(state.previous.conversations)
      ? state.previous.conversations
      : 'none';
  held.current.state = state;
  held.current.denials = read.breaks;
  return held.current.listed;
}
