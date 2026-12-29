// SPDX-License-Identifier: AGPL-3.0-only
// Team opens the first unread direct or group without marking it.
// A click or send moves the reader's marker (R36).

import { useEffect, useRef, useState, type ReactElement } from 'react';
import { Empty } from '../primitives/Absence.tsx';
import {
  readReceipt,
  shownReceipt,
  openingGroup,
  openingThread,
  teammatesOf,
  unreadOf,
  type AvailabilityChange,
  type DirectThread,
  type GroupAction,
  type GroupThread,
  type TeamConversation,
  type Teammate,
} from '../state/team.ts';
import { Conversation, type Waiting } from './TeamConversation.tsx';
import { Mine } from './TeamAvailability.tsx';
import { GroupHead, GroupList } from './TeamGroups.tsx';
import { Strip, type TeamWork } from './TeamStrip.tsx';
import { tellsWhatIsShown } from './use-seen.ts';

export type { TeamWork } from './TeamStrip.tsx';

/** The reader's conversations and what they may do in them (C71-D, C71-G). */
export interface TeamConversations extends Waiting {
  /** The reader's direct conversations, as the comment read returned them (C71-D). */
  readonly threads: readonly DirectThread[];
  /** A listed direct with no readable history cannot be treated as a new conversation. */
  readonly hasDirect?: (person: string) => boolean;
  /** The list confirms departure while the archive is pending or temporarily unavailable. */
  readonly awaitingArchive?: (id: string) => boolean;
  /** Move the reader's own read marker with this teammate; false where it was not taken. */
  readonly onMarkRead: (withPerson: string, upTo: string) => void | Promise<boolean>;
  /** Send a direct message: a comment with a two-person audience, through MP-4-5's comment command. */
  readonly onSend: (toPerson: string, body: string) => void;
  /** The group conversations the reader is a member of, as the comment read returned them (C71-G). */
  readonly groups: readonly GroupThread[];
  readonly onGroup: (action: GroupAction) => void | Promise<boolean>;
  /** The conversation the address asked for (a notification's door), opened first when present. */
  readonly asked?: Selected;
  /** Stable for this reader. The host distinguishes a fresh opening read from a cached one. */
  readonly follow?: (which: NonNullable<Selected>, refresh: boolean) => () => void;
}

export interface TeamPanelProps {
  /** Null while the team directory is unavailable. */
  readonly people: readonly Teammate[] | null;
  /** The reader's own person id. */
  readonly me: string;
  readonly onSetAvailability: (change: AvailabilityChange) => void;
  /** Null while the host has no view of a person's work: the name is plain text. */
  readonly work: TeamWork | null;
  /** Null while the host has no comment read for them: a face opens nothing and the room stays empty. */
  readonly conversations: TeamConversations | null;
}

/** What the conversation pane shows: a teammate's direct conversation or a group. */
type Selected = { readonly kind: 'person' | 'group'; readonly id: string } | null;

function opening(talk: TeamConversations | null, me: string): Selected {
  if (talk === null) return null;
  if (talk.asked !== undefined && talk.asked !== null) return talk.asked;
  const person = openingThread(talk.threads, me);
  if (person !== null) return { kind: 'person', id: person };
  const group = openingGroup(talk.groups, me);
  return group === null ? null : { kind: 'group', id: group };
}

/** Move the reader's own marker to the newest message, only when something is unread. */
function markRead(
  thread: TeamConversation | undefined,
  me: string,
  move: (upTo: string) => void,
): void {
  if (!thread) return;
  const upTo = readReceipt(thread, me);
  if (upTo !== null) move(upTo);
}

/** What the open conversation marks once its newest message is seen; null where nothing can be. */
function seenBy(
  thread: TeamConversation | undefined,
  mark: (upTo: string) => void | Promise<boolean>,
) {
  const receipt = thread === undefined ? null : shownReceipt(thread);
  return receipt === null ? null : { receipt, mark: () => mark(receipt) };
}

/** A group's send, or null once the reader has left it: they read what they had, and send nothing. */
function sendTo(talk: TeamConversations, group: GroupThread): ((body: string) => void) | null {
  if (group.left) return null;
  return (body) => {
    void talk.onGroup({ do: 'send', id: group.id, body });
  };
}

/** One conversation's unsent words, and what the reader may do with them. */
const waitingIn = (talk: TeamConversations, id: string): Waiting => ({
  unsent: talk.unsent.filter((one) => one.to === id),
  onResend: talk.onResend,
  onDiscard: talk.onDiscard,
  chatHref: talk.chatHref ?? (() => null),
});

/** During an outage only the already open direct editor keeps its recipient. */
function useRecipient(selected: Selected, teammates: readonly Teammate[] | null) {
  const [open, setOpen] = useState<string | null>(null);
  const id = selected?.kind === 'person' ? selected.id : null;
  const person = teammates?.find((one) => one.personId === id);
  if (teammates === null && id !== null && open === id) return { personId: id, short: 'Teammate' };
  const next = person?.personId ?? null;
  if (next !== open) setOpen(next);
  return person;
}

interface OpenProps {
  readonly talk: TeamConversations;
  readonly me: string;
  readonly selected: Selected;
  readonly teammates: readonly Teammate[] | null;
  readonly read: (selected: Selected) => void;
}

function OpenConversation(props: OpenProps): ReactElement {
  const { talk, me, selected } = props;
  const person = useRecipient(selected, props.teammates);
  const group =
    selected?.kind === 'group' ? talk.groups.find((g) => g.id === selected.id) : undefined;
  useFollow(talk.follow, selected, person !== undefined || (group !== undefined && !group.left));
  const onRead = () => props.read(selected);
  if (person !== undefined) {
    const thread = talk.threads.find((one) => one.with === person.personId);
    if (!thread && talk.hasDirect?.(person.personId))
      return <Empty look="inline" title="Nobody selected." />;
    return (
      <Conversation
        id={person.personId}
        to={person.short}
        thread={thread}
        me={me}
        onRead={onRead}
        seen={seenBy(thread, (upTo) => talk.onMarkRead(person.personId, upTo))}
        onSend={(body) => talk.onSend(person.personId, body)}
        waiting={waitingIn(talk, person.personId)}
      />
    );
  }
  if (group === undefined && selected?.kind === 'group' && talk.awaitingArchive?.(selected.id))
    return <Empty look="inline" title="You left this group." />;
  if (group === undefined) return <Empty look="inline" title="Nobody selected." />;
  return (
    <>
      {props.teammates === null ? null : (
        <GroupHead group={group} me={me} teammates={props.teammates} onGroup={talk.onGroup} />
      )}
      <Conversation
        id={group.id}
        to={group.name}
        thread={group}
        me={me}
        onRead={group.left ? null : onRead}
        seen={
          group.left
            ? null
            : seenBy(group, (upTo) => talk.onGroup({ do: 'read', id: group.id, upTo }))
        }
        onSend={sendTo(talk, group)}
        waiting={waitingIn(talk, group.id)}
      />
    </>
  );
}

/**
 * Read the selected conversation: the direct marker by `onMarkRead`, a group's
 * by its `read` action, and a group the reader has left not at all.
 */
function reader(talk: TeamConversations, me: string): (which: Selected) => void {
  return (which) => {
    if (which?.kind === 'person') {
      const thread = talk.threads.find((t) => t.with === which.id);
      markRead(thread, me, (upTo) => {
        void talk.onMarkRead(which.id, upTo);
      });
    } else if (which?.kind === 'group') {
      const group = talk.groups.find((g) => g.id === which.id);
      // A group the reader has left keeps no marker for them: the server refuses one.
      if (group?.left === true) return;
      markRead(group, me, (upTo) => {
        void talk.onGroup({ do: 'read', id: which.id, upTo });
      });
    }
  };
}

/** The group list and the open conversation, drawn only when the host gives conversations. */
function Talk(props: OpenProps & { readonly select: (which: Selected) => void }): ReactElement {
  const { talk, me, selected } = props;
  return (
    <>
      <GroupList
        groups={talk.groups}
        selected={selected?.kind === 'group' ? selected.id : null}
        unread={(group) => unreadOf(group, me)}
        onSelect={(id) => {
          props.select({ kind: 'group', id });
        }}
        teammates={props.teammates}
        onGroup={talk.onGroup}
      />
      <div className="tmc__conv" data-team="conversations">
        <OpenConversation {...props} />
      </div>
    </>
  );
}

/** The open conversation; the one a door asks for opens whenever the request changes. */
function useSelection(
  talk: TeamConversations | null,
  me: string,
): readonly [Selected, (which: Selected) => void] {
  const [selected, setSelected] = useState<Selected>(() => opening(talk, me));
  const asked = talk?.asked ?? null;
  const key = asked === null ? null : `${asked.kind}:${asked.id}`;
  // Undefined means chat is still loading. Null means it opened without a request.
  const [followed, setFollowed] = useState(talk === null ? undefined : key);
  const first = talk !== null && followed === undefined;
  if (first || (asked !== null && key !== followed)) {
    setFollowed(key);
    setSelected(opening(talk, me));
  }
  return [selected, setSelected];
}

function useFollow(
  follow: TeamConversations['follow'],
  selected: Selected,
  visible: boolean,
): void {
  const previous = useRef<TeamConversations['follow'] | null>(null);
  useEffect(() => {
    const refresh = previous.current === follow;
    previous.current = follow;
    if (!visible || selected === null) return;
    return follow?.(selected, refresh);
  }, [follow, selected, visible]);
}

export function TeamPanel(props: TeamPanelProps): ReactElement {
  const talk = props.conversations;
  const [selected, setSelected] = useSelection(talk, props.me);
  const mine = props.people?.find((person) => person.personId === props.me);
  const teammates = props.people === null ? null : teammatesOf(props.people, props.me);
  const read = talk === null ? null : reader(talk, props.me);
  const select = (which: Selected): void => {
    if (which?.kind !== selected?.kind || which?.id !== selected?.id) setSelected(which);
    // Choosing a conversation has shown none of it yet: its newest message does, once on screen.
    if (!tellsWhatIsShown()) read?.(which);
  };
  const unread = (id: string): number => {
    const thread = talk?.threads.find((t) => t.with === id);
    return thread === undefined ? 0 : unreadOf(thread, props.me);
  };
  return (
    <div className="tmc">
      {teammates === null ? null : (
        <Mine away={mine?.away ?? null} onSet={props.onSetAvailability} />
      )}
      <Strip
        teammates={teammates ?? []}
        selected={selected?.kind === 'person' ? selected.id : null}
        unread={unread}
        onSelect={talk === null ? null : (id) => select({ kind: 'person', id })}
        work={props.work}
      />
      {talk === null || read === null ? (
        <div className="tmc__conv" data-team="conversations" />
      ) : (
        <Talk
          talk={talk}
          me={props.me}
          teammates={teammates}
          selected={selected}
          select={select}
          read={read}
        />
      )}
    </div>
  );
}
