// SPDX-License-Identifier: AGPL-3.0-only
import { Avatar, Icon, IconButton, WaitingMark, waitingWords } from '@launchastro/ui';
import type {
  ChatConversationView,
  ChatConversationsResult,
  TeamListResult,
} from '../../../../../packages/core-wire/src/index.ts';
import type { OperationsClient } from '../../operations/client.ts';
import { useChatDirectory } from './chat-directory.tsx';
import { useChatList } from './chat-list.tsx';
import { pathTo } from '../../routes.ts';

export function ChatRail(props: {
  readonly client: OperationsClient;
  readonly grantKey: string;
  readonly here: string;
  readonly navigate: (path: string) => void;
}) {
  const chat = useChatList();
  const listed = chat?.listed;
  const value: ChatConversationsResult | null =
    listed === null || listed === undefined || listed === 'none'
      ? null
      : { ok: true, conversations: listed };
  // Only a direct conversation needs the team's names: no list, or only channels, asks none.
  const named = value?.conversations.some(isDirect) ?? false;
  const team = useChatDirectory(props, named);
  const members =
    team.state.outcome === 'ready' || team.state.outcome === 'empty'
      ? team.state.value
      : team.state.outcome === 'loading'
        ? team.state.previous
        : null;
  if (value === null || (named && team.state.outcome === 'denied')) return null;
  return (
    <RailRows
      retry={named && team.state.outcome === 'unavailable' ? team.reload : null}
      value={value}
      members={members}
      here={props.here}
      navigate={props.navigate}
    />
  );
}

/** A direct conversation the reader is still in: its row is named from the team. */
const isDirect = (one: ChatConversationView): boolean =>
  one.kind === 'direct' && one.members.length > 0;

function RailRow({
  one,
  person,
  selected,
}: {
  readonly one: ChatConversationView;
  readonly person: TeamListResult['people'][number] | undefined;
  readonly selected: string | null;
}) {
  const name = one.kind === 'direct' ? (person?.name ?? 'Teammate') : (one.name ?? 'Channel');
  const waiting = { unread: one.unread, mentions: one.mentions ?? 0 };
  const words = waitingWords(waiting);
  return (
    <a
      className={`rail__item${words === null ? '' : ' is-unread'}${selected === one.conversationId ? ' is-here' : ''}`}
      href={`${pathTo('agency:chat')}?conversation=${encodeURIComponent(one.conversationId)}`}
      aria-label={words === null ? undefined : `${name}, ${words}`}
      aria-current={selected === one.conversationId ? 'page' : undefined}
    >
      {one.kind === 'channel' ? (
        <span aria-hidden="true">#</span>
      ) : person ? (
        <Avatar name={name} personId={person.personId} decorative />
      ) : (
        <Icon name={one.kind === 'group' ? 'lock' : 'user'} size="sm" />
      )}
      <span className="crow__name">{name}</span>
      <WaitingMark {...waiting} />
    </a>
  );
}

function DirectHeading({ retry }: { readonly retry: (() => void) | null }) {
  return (
    <>
      <h3>Direct messages</h3>
      {retry ? (
        <button
          className="btn btn--sm"
          type="button"
          onClick={retry}
          aria-label="Retry teammate names"
        >
          Retry teammate names
        </button>
      ) : null}
    </>
  );
}

interface Rows {
  readonly retry: (() => void) | null;
  readonly value: ChatConversationsResult;
  readonly members: TeamListResult | null;
  readonly here: string;
  readonly navigate: (path: string) => void;
}

function RailRows({ retry, value, members, here, navigate }: Rows) {
  const selected = new URL(here, 'https://ops.example').searchParams.get('conversation');
  const team = new Map((members?.people ?? []).map((one) => [one.personId, one]));
  const recent = value.conversations
    .filter((one) => one.members.length > 0)
    .toSorted(
      (a, b) => (Date.parse(b.lastMessageAt ?? '') || 0) - (Date.parse(a.lastMessageAt ?? '') || 0),
    );
  return (
    <section className="chat-rail" aria-label="Chat">
      <RailHeading navigate={navigate} />
      {(['group', 'direct'] as const).map((kind) => (
        <div key={kind}>
          {kind === 'direct' ? <DirectHeading retry={retry} /> : null}
          {recent
            .filter((one) => (kind === 'group' ? one.kind !== 'direct' : one.kind === 'direct'))
            .map((one) => {
              const other =
                kind === 'direct' ? one.members.find((id) => id !== members?.you) : undefined;
              return (
                <RailRow
                  key={one.conversationId}
                  one={one}
                  selected={selected}
                  person={other ? team.get(other) : undefined}
                />
              );
            })}
          {kind === 'group' ? (
            <a className="rail__item" href={`${pathTo('agency:chat')}?browse=channels`}>
              Browse channels
            </a>
          ) : null}
        </div>
      ))}
    </section>
  );
}

function RailHeading({ navigate }: { readonly navigate: (path: string) => void }) {
  return (
    <>
      <div className="chat-rail__head">
        <h2>Chat</h2>
      </div>
      <div className="chat-rail__head">
        <h3>Channels</h3>
        <IconButton
          icon="plus"
          label="Create a channel"
          onClick={() => navigate(`${pathTo('agency:chat')}?create=channel`)}
        />
      </div>
    </>
  );
}
