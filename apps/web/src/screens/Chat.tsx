// SPDX-License-Identifier: AGPL-3.0-only
import { useCallback, useState } from 'react';
import {
  readReceipt,
  shownReceipt,
  ChatPage,
  ChatCreateDialog,
  ChatPeopleDialog,
  type ChatPageProps,
} from '@launchastro/ui';
import type { TaskSearchResult } from '../../../../packages/core-wire/src/index.ts';
import type { OperationsClient } from '../operations/client.ts';
import type { StorageLike } from '../session/storage-slot.ts';
import { ChatAbsence } from './team/chat-absence.tsx';
import { DirectoryView, useChatDirectory, type ChatMembers } from './team/chat-directory.tsx';
import { useChat } from './team/chat.ts';
import { useChatSelection } from './team/chat-selection.ts';
import { useChatOutbox } from './team/outbox.ts';
import { threadProps } from './team/chat-links.ts';
import { useChatTasks } from './team/chat-tasks.ts';
import { commandOf } from './team/commands.ts';
import { useChannelWrite, reactionProps } from './team/channel-write.ts';
import { ChatWrites, useDescription } from './team/channel-description.tsx';
import { ChannelBrowse } from './team/channel-browse.tsx';
import { editedMentions, seedMentions } from './task/mention-bindings.ts';
import { pathTo } from '../routes.ts';

interface ChatScreenProps {
  readonly client: OperationsClient;
  readonly grantKey: string;
  readonly storage: StorageLike | null;
  readonly address: string;
  readonly navigate: (path: string) => void;
  readonly taskPanel?: { readonly open: (taskKey: string, door: 'open') => void };
}

function useSearchTasks(client: OperationsClient) {
  return useCallback(
    async (query: string) => {
      const answer = await client.read<TaskSearchResult>('task.search', { query });
      return 'value' in answer ? answer.value.hits : [];
    },
    [client],
  );
}

function useChatScreen(props: ChatScreenProps, members: ChatMembers) {
  const address = new URL(props.address, 'https://ops.example');
  const requested =
    address.searchParams.get('browse') === 'channels'
      ? null
      : address.searchParams.get('conversation');
  const chat = useChat(props.client, props.grantKey, requested, members.you);
  const outbox = useChatOutbox(props.client, props.grantKey, props.storage, chat.run);
  const creating = address.searchParams.get('create') === 'channel';
  const [showPeople, setShowPeople] = useState<string | null>(null);
  const selection = useChatSelection(chat, members, requested);
  const description = useDescription(props, members.you, selection.view, chat.list !== null);
  if (
    showPeople !== null &&
    (selection.group?.id !== showPeople || !selection.group.canManage || selection.group.left)
  )
    setShowPeople(null);
  const tasks = useChatTasks(props.client, props.grantKey, selection.thread?.messages ?? []);
  const searchTasks = useSearchTasks(props.client);
  const close = (): void => props.navigate(pathTo('agency:chat'));
  return {
    because: chat.because,
    chat,
    outbox,
    address,
    requested,
    creating,
    showPeople,
    setShowPeople,
    description,
    ...selection,
    tasks,
    searchTasks,
    close,
  };
}

type Model = ReturnType<typeof useChatScreen>;
async function markLatestRead({ view, thread, chat }: Model, me: string): Promise<boolean> {
  if (!view?.members.includes(me) || !thread) return false;
  const upTo = readReceipt(thread, me);
  if (upTo === null) return false;
  const answer = await chat.run('chat.mark_read', { conversationId: view.conversationId, upTo });
  return 'value' in answer;
}

/** What was on screen (#4055): the conversation or a thread, to its newest message or `messageId`. */
async function markShown(
  { view, thread, chat }: Model,
  me: string,
  threadId: string | null,
  messageId?: string,
): Promise<boolean> {
  if (!view?.members.includes(me) || !thread) return false;
  const newest = shownReceipt(thread);
  const upTo =
    messageId === undefined
      ? threadId === null
        ? newest
        : thread.messages.findLast((one) => one.id === threadId || one.parentId === threadId)?.at
      : thread.messages.find((one) => one.id === messageId)?.at;
  if (newest === null || upTo === null || upTo === undefined) return false;
  const answer = await chat.run('chat.mark_read', {
    conversationId: view.conversationId,
    upTo,
    ...(threadId === null ? {} : { threadId }),
  });
  return 'value' in answer;
}

function starter(model: Model, members: ChatMembers): string | null {
  return model.view?.creatorId === members.you
    ? 'you'
    : (model.people.find((one) => one.personId === model.view?.creatorId)?.name ?? null);
}

function waitingFor(outbox: Model['outbox'], to: string | undefined) {
  return {
    unsent: outbox.unsent.filter((one) => one.to === to),
    onResend: outbox.onResend,
    onDiscard: outbox.onDiscard,
  };
}

function pageFor(
  props: ChatScreenProps,
  members: ChatMembers,
  model: Model,
  reactions: ReturnType<typeof useChannelWrite>,
): ChatPageProps | null {
  const { view, thread, other, outbox, setShowPeople } = model;
  if (view === undefined || thread === undefined) return null;
  const to = view.kind === 'direct' ? other : view.conversationId;
  const member = view.members.includes(members.you);
  return {
    name: model.name,
    conversationId: view.conversationId,
    kind: view.kind,
    about: view.about ?? null,
    createdAt: view.createdAt ?? null,
    startedBy: starter(model, members),
    onDescription: model.description.open,
    me: members.you,
    people: model.people.filter((person) => view.members.includes(person.personId)),
    keepsMention: model.keepsMention,
    messages: thread.messages,
    lastRead: thread.lastRead,
    readAtMarker: thread.readAtMarker,
    tasks: model.tasks,
    target: model.address.hash.slice(1) || null,
    ...threadProps(model.address, props.navigate, thread.messages),
    canSend: member,
    replyDrafts: model.replyDrafts,
    onPeople: members.people && view.canManage ? () => setShowPeople(view.conversationId) : null,
    onRead: () => markLatestRead(model, members.you),
    receipt: member ? shownReceipt(thread) : null,
    onSeen: (threadId, messageId) => markShown(model, members.you, threadId, messageId),
    ...reactionProps(reactions, member, (change) => model.chat.reread(view.conversationId, change)),
    waiting: waitingFor(outbox, to),
    onSend: (body, bindings, parentId) => {
      if (to !== undefined) outbox.onSend(view.kind, to, body, bindings, parentId);
    },
    searchTasks: model.searchTasks,
    translateMentions: editedMentions,
    seedMentions,
    onOpenTask: (key) => props.taskPanel?.open(key, 'open'),
    copyLink: model.copyLink,
  };
}

interface DialogProps {
  readonly members: ChatMembers;
  readonly model: Model;
}

type ChannelProps = DialogProps & { readonly props: ChatScreenProps };

function ChannelDialogs({ props, members, model }: ChannelProps) {
  const write = useChannelWrite(props.client, props.grantKey);
  const people =
    members.people === null ? null : model.people.filter((one) => one.personId !== members.you);
  // This component is keyed by address. An outage can keep an open form but cannot open one.
  const [opened, setOpened] = useState(people !== null);
  if (!opened && people !== null) setOpened(true);
  const create: Parameters<typeof ChatCreateDialog>[0]['onGroup'] = (action) => {
    if (action.do !== 'start' || members.people === null) return;
    write.run('chat.start_group', commandOf(action)[1], (id) =>
      props.navigate(`${pathTo('agency:chat')}?conversation=${encodeURIComponent(id)}`),
    );
  };
  return (
    <>
      {model.creating && opened ? (
        <ChatCreateDialog
          onClose={model.close}
          people={people}
          retry={members.retry}
          because={write.because}
          pending={write.pending}
          onGroup={create}
        />
      ) : null}
      {model.description.dialog}
      <PeopleDialog model={model} members={members} />
    </>
  );
}

function PeopleDialog({ model, members }: DialogProps) {
  const { group } = model;
  const people = members.people === null ? null : model.people;
  if (!group?.canManage || group.left || model.showPeople !== group.id) return null;
  return (
    <ChatPeopleDialog
      key={model.view?.joinedAt}
      group={group}
      retry={members.retry}
      me={members.you}
      people={people}
      onClose={() => model.setShowPeople(null)}
      onGroup={(action) => {
        if (people !== null) void model.chat.run(...commandOf(action));
      }}
    />
  );
}

function ChatSession({
  props,
  members,
}: {
  readonly props: ChatScreenProps;
  readonly members: ChatMembers;
}) {
  const model = useChatScreen(props, members);
  const reactions = useChannelWrite(props.client, props.grantKey, model.view);
  const page = pageFor(props, members, model, reactions);
  return (
    <>
      {model.address.searchParams.get('browse') === 'channels' ? (
        <ChannelBrowse {...props} />
      ) : page === null ? (
        <ChatAbsence chat={model.chat} requested={model.requested} />
      ) : (
        <ChatPage key={JSON.stringify([page.conversationId, model.view?.joinedAt])} {...page} />
      )}
      <ChannelDialogs key={props.address} props={props} members={members} model={model} />
      {model.creating || (reactions.because ?? model.because) === null ? null : (
        <p className="field__error" role="alert">
          {reactions.because ?? model.because}
        </p>
      )}
    </>
  );
}

export function ChatScreen(props: ChatScreenProps) {
  const team = useChatDirectory(props);
  // Keep retry IDs through a transport change, but retire them on refusal or a new reader.
  const [reader, setReader] = useState<string | null>(null);
  if (team.state.outcome === 'ready' && reader !== team.state.value.you)
    setReader(team.state.value.you);
  if (team.state.outcome === 'empty' && reader !== null) setReader(null);
  const owner = JSON.stringify([props.grantKey, reader, team.breaks]);
  return (
    <ChatWrites key={owner} grantKey={props.grantKey}>
      <DirectoryView team={team}>
        {(members) => (
          <ChatSession
            key={JSON.stringify([props.grantKey, members.you])}
            props={props}
            members={members}
          />
        )}
      </DirectoryView>
    </ChatWrites>
  );
}
