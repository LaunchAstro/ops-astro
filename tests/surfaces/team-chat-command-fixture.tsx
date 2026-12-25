// SPDX-License-Identifier: AGPL-3.0-only

import { act } from 'react';
import type {
  CallResult,
  CommandOutcome,
  OperationsClient,
} from '../../apps/web/src/operations/client.ts';
import { TeamScreen } from '../../apps/web/src/screens/Team.tsx';
import { useChat, type ChatModel } from '../../apps/web/src/screens/team/chat.ts';
import { ChatScreen } from '../../apps/web/src/screens/Chat.tsx';
import { ChatListProvider } from '../../apps/web/src/screens/team/chat-list.tsx';
import { mount } from './mount.tsx';
import { heldServer } from './team-chat-held-stand-in.ts';
import { GROUP } from './team-chat-stand-in.ts';

export type Result = CallResult<CommandOutcome>;
export const OK: Result = { ok: true, value: { recordId: GROUP, revision: 1 } };
export const LOST: Result = { unavailable: true, because: 'Answer lost.' };
export const NO: Result = { refused: true, code: 'NOT_FOUND', names: [], fixes: ['Read again.'] };
export const BODY = { conversationId: GROUP, remove: ['p-cy'] };
export const settle = async () => {
  await act(async () => {
    await new Promise((resolve) => {
      setTimeout(resolve, 10);
    });
  });
};
export async function until(check: () => boolean, deadline = Date.now() + 2000): Promise<void> {
  if (check()) return;
  if (Date.now() > deadline) throw new Error('Chat did not settle.');
  await settle();
  await until(check, deadline);
}
export function deferred() {
  let release!: (value: Result) => void;
  const promise = new Promise<Result>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}
export async function runner(client = heldServer().client, owner = 'alpha:ana:0') {
  let chat: ChatModel;
  function Host(props: { client: OperationsClient; owner: string }) {
    chat = useChat(props.client, props.owner);
    return <p>{chat.because}</p>;
  }
  const m = await mount(<Host client={client} owner={owner} />);
  await until(() => chat.settled);
  return {
    m,
    list: () => chat.list,
    run: (...args: Parameters<ChatModel['run']>) => chat.run(...args),
    replace: async (next: OperationsClient, key = owner) => {
      await m.render(<Host client={next} owner={key} />);
      await until(() => chat.settled);
    },
  };
}
export function start(
  host: Awaited<ReturnType<typeof runner>>,
  ...args: Parameters<ChatModel['run']>
) {
  let pending!: ReturnType<ChatModel['run']>;
  act(() => {
    pending = host.run(...args);
  });
  return pending;
}
export async function releaseAnswer(api: ReturnType<typeof heldServer>) {
  await act(async () => {
    api.letGo();
    await new Promise((resolve) => {
      setTimeout(resolve, 10);
    });
  });
}
export async function run(
  host: Awaited<ReturnType<typeof runner>>,
  options?: { operationId: string },
) {
  let result: Result = LOST;
  await act(async () => {
    result = await host.run('chat.change_members', BODY, options);
  });
  return result;
}
export function chatPage(api: ReturnType<typeof heldServer>, id: string) {
  const grantKey = 'alpha:ana:0';
  return (
    <ChatListProvider client={api.client} grantKey={grantKey}>
      <ChatScreen
        client={api.client}
        grantKey={grantKey}
        storage={null}
        address={`/chat?conversation=${id}`}
        navigate={() => {}}
      />
    </ChatListProvider>
  );
}

export async function team() {
  const api = heldServer();
  const m = await mount(<TeamScreen client={api.client} grantKey="alpha:ana:0" />);
  await until(() => m.all('.tmc__conv .msg').length > 0);
  await m.click(`[data-group="${GROUP}"]`);
  return { api, m };
}
export const commands = (api: ReturnType<typeof heldServer>, path: string) =>
  api.sent.filter((one) => one.at === path);
