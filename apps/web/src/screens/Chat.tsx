// SPDX-License-Identifier: AGPL-3.0-only
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ChatPage,
  ChatCreateDialog,
  ChatPeopleDialog,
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
import { useChatTasks } from './team/chat-tasks.ts';
import { commandOf } from './team/commands.ts';
import { editedMentions, seedMentions } from './task/mention-bindings.ts';
import { pathTo } from '../routes.ts';
import type { TaskPanelHost } from './task/panel-host.ts';

interface ChatScreenProps {
  readonly client: OperationsClient;
  readonly grantKey: string;
  readonly storage: StorageLike | null;
  readonly address: string;
  readonly navigate: (path: string) => void;
  readonly taskPanel?: TaskPanelHost;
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
  const talk = talkOf(chat, members.you);
  const view =
    chat.list === null || chat.list === 'none'
      ? undefined
      : chat.list.find((one) => one.conversationId === requested);
  const other = view?.members.find((id) => id !== members.you);
  const thread =
    view?.kind === 'group'
      ? talk?.groups.find((one) => one.id === requested)
      : talk?.threads.find((one) => one.with === other);
  const tasks = useChatTasks(props.client, props.grantKey, thread?.messages ?? []);
  const searchTasks = useSearchTasks(props.client);
  const people = teammates(members);
  const group = talk?.groups.find((one) => one.id === requested);
  const close = (): void => props.navigate(pathTo('agency:chat'));
  const name =
    view?.kind === 'group'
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
function pageFor(
  props: ChatScreenProps,
  members: TeamListResult,
  model: Model,
): ChatPageProps | null {
  const { view, thread, other, outbox, chat } = model;
  if (view === undefined || thread === undefined) return null;
  const to = view.kind === 'group' ? view.conversationId : other;
  return {
    name: model.name,
    conversationId: view.conversationId,
    kind: view.kind,
    me: members.you,
    people: model.people.filter((person) => view.members.includes(person.personId)),
    messages: thread.messages,
    lastRead: thread.lastRead,
    tasks: model.tasks,
    target: model.address.hash.slice(1) || null,
    canSend: view.members.includes(members.you),
    onPeople: view.canManage ? () => model.setShowPeople(view.conversationId) : null,
    onRead: () => {
      const newest = thread.messages.at(-1)?.at;
      if (
        newest !== undefined &&
        (thread.lastRead === null || Date.parse(newest) > Date.parse(thread.lastRead))
      )
        void chat.run('chat.mark_read', { conversationId: view.conversationId, upTo: newest });
    },
    waiting: {
      unsent: outbox.unsent.filter((one) => one.to === to),
      onResend: outbox.onResend,
      onDiscard: outbox.onDiscard,
    },
    onSend: (body, mentions = []) => {
      if (to !== undefined) outbox.onSend(view.kind, to, body, mentions);
    },
    searchTasks: model.searchTasks,
    translateMentions: editedMentions,
    seedMentions,
    onOpenTask: (key) => props.taskPanel?.open(key, 'open'),
    copyLink: async (id) => {
      await navigator.clipboard.writeText(
        `${location.origin}${pathTo('agency:chat')}?conversation=${encodeURIComponent(view.conversationId)}#${encodeURIComponent(id)}`,
      );
    },
  };
}

function useCreateChannel(props: ChatScreenProps, model: Model) {
  const [pending, setPending] = useState(false);
  const generation = useRef(0);
  useEffect(() => {
    setPending(false);
    return () => {
      generation.current += 1;
    };
  }, [props.client, props.grantKey, model.creating]);
  const create: Parameters<typeof ChatCreateDialog>[0]['onGroup'] = (action) => {
    if (pending) return;
    const asked = generation.current;
    setPending(true);
    void model.chat
      .run(...commandOf(action))
      .then((result: Awaited<ReturnType<OperationsClient['mutate']>>) => {
        if (generation.current === asked) {
          setPending(false);
          if ('value' in result)
            props.navigate(
              `${pathTo('agency:chat')}?conversation=${encodeURIComponent(result.value.recordId)}`,
            );
        }
        return result;
      });
  };
  return { pending, create };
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
  const { pending, create } = useCreateChannel(props, model);
  const { group } = model;
  const people = model.people.filter((one) => one.personId !== members.you);
  return (
    <>
      {model.creating ? (
        <ChatCreateDialog
          onClose={model.close}
          people={people}
          because={model.because}
          pending={pending}
          onGroup={create}
        />
      ) : null}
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
  const page = pageFor(props, members, model);
  return (
    <>
      {page === null ? (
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
      <ChannelDialogs props={props} members={members} model={model} />
      {model.creating || model.because === null ? null : (
        <p className="field__error" role="alert">
          {model.because}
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
