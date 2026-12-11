// SPDX-License-Identifier: AGPL-3.0-only
import { useCallback, useState } from 'react';
import {
  ChatPage,
  ChatCreateDialog,
  ChatPeopleDialog,
  ChatDescription,
  Empty,
  type ChatPageProps,
  type Teammate,
} from '@launchastro/ui';
import type { TaskSearchResult, TeamListResult } from '../../../../packages/core-wire/src/index.ts';
import type { OperationsClient } from '../operations/client.ts';
import type { StorageLike } from '../session/storage-slot.ts';
import { useRead } from '../data/use-read.ts';
import { RecordState } from '../views/record-state.tsx';
import { useChat, talkOf } from './team/chat.ts';
import { useChatOutbox } from './team/outbox.ts';
import { threadAddress, messageAddress } from './team/chat-links.ts';
import { useChatTasks } from './team/chat-tasks.ts';
import { commandOf } from './team/commands.ts';
import { useChannelWrite, reactionProps } from './team/channel-write.ts';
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

function teammates(value: TeamListResult): readonly Teammate[] {
  return value.people.map((person) => ({
    personId: person.personId,
    name: person.name,
    short: person.name.split(/\s/u)[0] ?? person.name,
    away: person.availability?.state === 'away' ? { reason: person.availability.reason } : null,
  }));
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

function useChatScreen(props: ChatScreenProps, members: TeamListResult) {
  const [because, say] = useState<string | null>(null);
  const chat = useChat(props.client, props.grantKey, say);
  const outbox = useChatOutbox(props.client, props.grantKey, props.storage, chat.run);
  const address = new URL(props.address, 'https://ops.example');
  const requested = address.searchParams.get('conversation');
  const creating = address.searchParams.get('create') === 'channel';
  const [showPeople, setShowPeople] = useState<string | null>(null);
  const [description, setDescription] = useState<string | null>(null);
  const talk = talkOf(chat, members.you);
  const view =
    chat.list === null || chat.list === 'none'
      ? undefined
      : chat.list.find((one) => one.conversationId === requested);
  const other = view?.members.find((id) => id !== members.you);
  const thread =
    view !== undefined && view.kind !== 'direct'
      ? talk?.groups.find((one) => one.id === requested)
      : talk?.threads.find((one) => one.with === other);
  const tasks = useChatTasks(props.client, props.grantKey, thread?.messages ?? []);
  const searchTasks = useSearchTasks(props.client);
  const people = teammates(members);
  const group = talk?.groups.find((one) => one.id === requested);
  const close = (): void => props.navigate(pathTo('agency:chat'));
  const name =
    view !== undefined && view.kind !== 'direct'
      ? (view.name ?? 'A channel you left')
      : (people.find((person) => person.personId === other)?.name ?? 'Teammate');
  return {
    because,
    chat,
    outbox,
    address,
    requested,
    creating,
    showPeople,
    setShowPeople,
    description,
    setDescription,
    view,
    other,
    thread,
    tasks,
    searchTasks,
    people,
    group,
    close,
    name,
  };
}

type Model = ReturnType<typeof useChatScreen>;
function markLatestRead({ view, thread, chat }: Model): void {
  if (view === undefined || thread === undefined) return;
  const newest = thread.messages.at(-1)?.at;
  if (
    newest !== undefined &&
    (thread.lastRead === null || Date.parse(newest) > Date.parse(thread.lastRead))
  )
    void chat.run('chat.mark_read', { conversationId: view.conversationId, upTo: newest });
}

function starter(model: Model, members: TeamListResult): string | null {
  return model.view?.creatorId === members.you
    ? 'you'
    : (model.people.find((one) => one.personId === model.view?.creatorId)?.name ?? null);
}

function pageFor(
  props: ChatScreenProps,
  members: TeamListResult,
  model: Model,
  reactions: ReturnType<typeof useChannelWrite>,
): ChatPageProps | null {
  const { view, thread, other, outbox } = model;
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
    onDescription: view.canManage ? () => model.setDescription(view.conversationId) : null,
    me: members.you,
    people: model.people.filter((person) => view.members.includes(person.personId)),
    messages: thread.messages,
    lastRead: thread.lastRead,
    tasks: model.tasks,
    target: model.address.hash.slice(1) || null,
    threadId: model.address.searchParams.get('thread'),
    onThread: (id) => props.navigate(threadAddress(model.address, id)),
    canSend: member,
    onPeople: view.canManage ? () => model.setShowPeople(view.conversationId) : null,
    onRead: () => markLatestRead(model),
    ...reactionProps(reactions, member, () => model.chat.reread(view.conversationId)),
    waiting: {
      unsent: outbox.unsent.filter((one) => one.to === to),
      onResend: outbox.onResend,
      onDiscard: outbox.onDiscard,
    },
    onSend: (body, mentions = [], parentId) => {
      if (to !== undefined) outbox.onSend(view.kind, to, body, mentions, parentId);
    },
    searchTasks: model.searchTasks,
    translateMentions: editedMentions,
    seedMentions,
    onOpenTask: (key) => props.taskPanel?.open(key, 'open'),
    copyLink: async (id) => {
      const message = thread.messages.find((one) => one.id === id);
      if (message !== undefined)
        await navigator.clipboard.writeText(
          messageAddress(location.origin, view.conversationId, message),
        );
    },
  };
}

function ChannelDialogs({
  props,
  members,
  model,
}: {
  readonly props: ChatScreenProps;
  readonly members: TeamListResult;
  readonly model: Model;
}) {
  const write = useChannelWrite(props.client, props.grantKey);
  const create: Parameters<typeof ChatCreateDialog>[0]['onGroup'] = (action) => {
    if (action.do !== 'start') return;
    write.run('chat.start_group', commandOf(action)[1], (id) =>
      props.navigate(`${pathTo('agency:chat')}?conversation=${encodeURIComponent(id)}`),
    );
  };
  const people = model.people.filter((one) => one.personId !== members.you);
  return (
    <>
      {model.creating ? (
        <ChatCreateDialog
          onClose={model.close}
          people={people}
          because={write.because}
          pending={write.pending}
          onGroup={create}
        />
      ) : null}
      {model.description === model.view?.conversationId && model.view?.canManage ? (
        <ChatDescription
          key={model.description}
          about={model.view.about ?? ''}
          pending={write.pending}
          because={write.because}
          onClose={() => model.setDescription(null)}
          onSave={(about) =>
            write.run('chat.rename_group', { conversationId: model.description, about }, () =>
              model.setDescription(null),
            )
          }
        />
      ) : null}
      <PeopleDialog model={model} members={members} />
    </>
  );
}

function PeopleDialog({
  model,
  members,
}: {
  readonly model: Model;
  readonly members: TeamListResult;
}) {
  const { group } = model;
  const people = model.people.filter((one) => one.personId !== members.you);
  return (
    <>
      {model.showPeople === model.view?.conversationId && group !== undefined && group.canManage ? (
        <ChatPeopleDialog
          group={group}
          me={members.you}
          people={people}
          onClose={() => model.setShowPeople(null)}
          onGroup={(action) => {
            void model.chat.run(...commandOf(action));
          }}
        />
      ) : null}
    </>
  );
}

function ChatSession({
  props,
  members,
}: {
  readonly props: ChatScreenProps;
  readonly members: TeamListResult;
}) {
  const model = useChatScreen(props, members);
  const reactions = useChannelWrite(props.client, props.grantKey);
  const page = pageFor(props, members, model, reactions);
  return (
    <>
      {model.address.searchParams.get('browse') === 'channels' ? (
        <ChannelBrowse {...props} />
      ) : page === null ? (
        <Empty
          look="inline"
          title={
            model.requested === null
              ? 'Choose a conversation from Chat in the menu.'
              : 'This conversation is not available.'
          }
        />
      ) : (
        <ChatPage key={`${props.grantKey}:${page.conversationId}`} {...page} />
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
  const team = useRead<TeamListResult>({
    grantKey: props.grantKey,
    deps: [props.client],
    run: () => props.client.read<TeamListResult>('team.list', {}),
  });
  return (
    <RecordState state={team.state} subject="team" onRetry={team.reload} keep>
      {(members) => <ChatSession key={props.grantKey} props={props} members={members} />}
    </RecordState>
  );
}
