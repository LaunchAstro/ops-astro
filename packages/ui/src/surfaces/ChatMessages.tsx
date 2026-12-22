// SPDX-License-Identifier: AGPL-3.0-only
import { Fragment, useState, type ReactElement, type ReactNode } from 'react';
import { AddReaction, ReactionCounts, type ReactToMessage } from './ChatReactions.tsx';
import { Avatar } from '../kit/marks.tsx';
import { IconButton } from '../kit/controls.tsx';
import { Icon } from '../primitives/Icon.tsx';
import { Spill } from '../primitives/Status.tsx';
import type { DrawnState } from '../state/project.ts';
import { isUnread, type ReadBoundary, type TeamMessage, type Teammate } from '../state/team.ts';

export interface ChatTask {
  readonly key: string;
  readonly title: string;
  readonly state: DrawnState;
}

export function TaskChip(props: {
  readonly task: ChatTask;
  readonly onOpen: (key: string) => void;
}): ReactElement {
  return (
    <button
      type="button"
      className="chip tchip"
      aria-label={`Open ${props.task.key}: ${props.task.title}, ${props.task.state.word}`}
      onClick={() => props.onOpen(props.task.key)}
    >
      <span className="tchip__key">{props.task.key}</span>
      <span className="tchip__t">{props.task.title}</span>
      <Spill state={props.task.state} />
    </button>
  );
}

const clock = new Intl.DateTimeFormat('en-AU', { hour: 'numeric', minute: '2-digit' });
const date = new Intl.DateTimeFormat('en-AU', { day: 'numeric', month: 'long', year: 'numeric' });
const dayKey = (at: string): string => new Date(at).toDateString();
const dayLabel = (at: string): string => {
  const today = new Date();
  if (dayKey(at) === today.toDateString()) return 'Today';
  today.setDate(today.getDate() - 1);
  return dayKey(at) === today.toDateString() ? 'Yesterday' : date.format(new Date(at));
};

export function DayDivider(props: {
  readonly children: string;
  readonly unread?: boolean;
}): ReactElement {
  return (
    <div
      className={`day${props.unread === true ? ' day--new' : ''}`}
      role="separator"
      aria-label={props.children}
    >
      {props.children}
    </div>
  );
}

function MessageWords(props: {
  readonly body: string;
  readonly people: readonly Teammate[];
  readonly me: string;
  readonly tasks: ReadonlyMap<string, ChatTask>;
  readonly onOpenTask: (key: string) => void;
}): ReactElement {
  const escaped = props.people
    .map((person) => person.name.replaceAll(/[.*+?^${}()|[\]\\]/gu, '\\$&'))
    .toSorted((a, b) => b.length - a.length);
  const pattern = new RegExp(
    `(?<![\\p{L}\\p{N}_])(?:#[A-Z][A-Z0-9]*-\\d+(?![\\p{L}\\p{N}_])${escaped.length === 0 ? '' : `|@(?:${escaped.join('|')})(?![\\p{L}\\p{N}_])`})`,
    'gu',
  );
  const words: ReactNode[] = [];
  let from = 0;
  for (const match of props.body.matchAll(pattern)) {
    words.push(props.body.slice(from, match.index));
    const token = match[0];
    const task = token.startsWith('#') ? props.tasks.get(token.slice(1)) : undefined;
    const person = token.startsWith('@')
      ? props.people.find((one) => `@${one.name}` === token)
      : undefined;
    if (task === undefined) {
      words.push(
        person === undefined ? (
          token
        ) : (
          <span
            key={match.index}
            className={`mention${person.personId === props.me ? ' mention--me' : ''}`}
          >
            {token}
          </span>
        ),
      );
    } else words.push(<TaskChip key={match.index} task={task} onOpen={props.onOpenTask} />);
    from = match.index + token.length;
  }
  words.push(props.body.slice(from));
  return <p className="msg__text">{words}</p>;
}

/** A late list can complete the opening marker once. Later reads leave the divider in place. */
export function useOpeningBoundary({ lastRead, readAtMarker }: ReadBoundary): ReadBoundary {
  const [opening, setOpening] = useState({ lastRead, readAtMarker });
  if (opening.lastRead === lastRead && !opening.readAtMarker && readAtMarker)
    setOpening({ lastRead, readAtMarker });
  return opening;
}

interface ChatMessagesProps extends ReadBoundary {
  readonly conversationId: string;
  readonly name: string;
  readonly messages: readonly TeamMessage[];
  readonly me: string;
  readonly people: readonly Teammate[];
  readonly tasks: ReadonlyMap<string, ChatTask>;
  readonly target: string | null;
  readonly onOpenTask: (key: string) => void;
  readonly onCopy: (messageId: string) => void;
  readonly onReact?: ReactToMessage | undefined;
  readonly reactionPending?: boolean;
  readonly onReply?: ((id: string) => void) | undefined;
  readonly replyCounts?: ReadonlyMap<string, number>;
}

function MessageActions({
  message,
  props,
}: {
  readonly message: TeamMessage;
  readonly props: ChatMessagesProps;
}): ReactElement {
  return (
    <div className="msg__bar" aria-label="Message actions">
      {props.onReact ? (
        <AddReaction
          message={message}
          onReact={props.onReact}
          pending={props.reactionPending === true}
        />
      ) : null}
      {props.onReply ? (
        <IconButton
          icon="reply"
          label="Reply in thread"
          onClick={() => props.onReply?.(message.id)}
        />
      ) : null}
      <IconButton icon="link" label="Copy link" onClick={() => props.onCopy(message.id)} />
      <button
        type="button"
        className="ibtn"
        aria-label="Make a task"
        title="Make a task"
        data-new-task
        data-new-task-title={message.body.slice(0, 70)}
        data-new-task-label={`Chat: ${props.name}`}
      >
        <Icon name="task" />
      </button>
    </div>
  );
}

function ReplyCount({
  props,
  message,
}: {
  readonly props: ChatMessagesProps;
  readonly message: TeamMessage;
}) {
  return (
    <>
      {props.onReply ? (
        <button
          type="button"
          className="btn btn--ghost btn--sm"
          data-thread-root={message.id}
          onClick={() => props.onReply?.(message.id)}
        >
          {(props.replyCounts?.get(message.id) ?? 0) === 0
            ? 'Reply in thread'
            : `${props.replyCounts?.get(message.id)} ${(props.replyCounts?.get(message.id) ?? 0) === 1 ? 'reply' : 'replies'}`}
        </button>
      ) : null}
    </>
  );
}

function Message({
  message,
  continuation,
  props,
}: {
  readonly message: TeamMessage;
  readonly continuation: boolean;
  readonly props: ChatMessagesProps;
}): ReactElement {
  return (
    <article
      id={message.id}
      data-message={message.id}
      className={`msg${continuation ? ' msg--cont' : ''}${props.target === message.id ? ' flash-target' : ''}`}
    >
      {continuation ? (
        <span className="msg__gutter">
          <time dateTime={message.at}>{clock.format(new Date(message.at))}</time>
        </span>
      ) : (
        <Avatar name={message.author} personId={message.authorId} decorative />
      )}
      <div>
        {continuation ? null : (
          <div className="msg__head">
            <b>{message.author}</b>
            <time dateTime={message.at}>{clock.format(new Date(message.at))}</time>
          </div>
        )}
        <MessageWords {...props} body={message.body} />
        <ReactionCounts
          message={message}
          onReact={props.onReact}
          pending={props.reactionPending === true}
        />
        <ReplyCount props={props} message={message} />
      </div>
      <MessageActions props={props} message={message} />
    </article>
  );
}

export function ChatMessages(props: ChatMessagesProps): ReactElement {
  const firstUnread = props.messages.findIndex((message) => isUnread(props, message, props.me));
  return (
    <>
      {props.messages.map((message, index) => {
        const previous = props.messages[index - 1];
        const newDay = previous === undefined || dayKey(previous.at) !== dayKey(message.at);
        const continuation =
          !newDay &&
          index !== firstUnread &&
          previous?.authorId === message.authorId &&
          Date.parse(message.at) - Date.parse(previous.at) <= 300_000;
        return (
          <Fragment key={message.id}>
            {newDay ? <DayDivider>{dayLabel(message.at)}</DayDivider> : null}
            {index === firstUnread ? <DayDivider unread>New</DayDivider> : null}
            <Message props={props} message={message} continuation={continuation} />
          </Fragment>
        );
      })}
    </>
  );
}
