// SPDX-License-Identifier: AGPL-3.0-only
//
// The Team panel's conversation, direct (C71-D) or group (C71-G): the thread
// in the task thread's dialect and the composer. Its newest message on screen in
// a window in front reads it (#4055), as does a click into it; a send moves the sender's marker
// in the comment command's own transaction (R36). Words the server has not taken wait between the two
// (#1339). A send with no answer also comes back into the composer, if it is
// still empty, and sending those words unchanged resends them under their
// first operation id. Edit moves refused words back only into an empty
// composer, and they stay kept until the words in the box are sent.

import { useEffect, useRef, type ReactElement } from 'react';
import { Avatar } from '../kit/marks.tsx';
import { ReactionCounts } from './ChatReactions.tsx';
export type { Waiting } from './chat-outbox.tsx';
import { UnsentList, useBox, type Waiting } from './chat-outbox.tsx';
import { useSeen } from './use-seen.ts';
import type { TeamConversation, TeamMessage, Unsent } from '../state/team.ts';

const stamp = new Intl.DateTimeFormat('en-AU', {
  day: 'numeric',
  month: 'short',
  hour: 'numeric',
  minute: '2-digit',
});

function Message(props: { readonly message: TeamMessage; readonly me: string }): ReactElement {
  const { message } = props;
  return (
    <div className="msg" data-message={message.id}>
      <Avatar name={message.author} personId={message.authorId} decorative />
      <div className="msg__body">
        <div className="msg__meta">
          <b>{message.authorId === props.me ? 'You' : message.author}</b>{' '}
          <time className="msg__at" dateTime={message.at}>
            {stamp.format(new Date(message.at))}
          </time>
        </div>
        <p className="msg__text">{message.body}</p>
        {(message.reactions?.length ?? 0) > 0 ? (
          <ReactionCounts message={message} readOnly />
        ) : null}
      </div>
    </div>
  );
}

function Composer(props: {
  readonly to: string;
  readonly onSend: (body: string) => void;
  readonly waiting: Waiting;
}): ReactElement {
  const { text, setText, take, send, shown } = useBox(props.waiting, props.onSend);
  const field = useRef<HTMLInputElement>(null);
  const label = `Message ${props.to}`;
  const edit = (one: Unsent): void => {
    if (text !== '') return;
    take(one);
    field.current?.focus();
  };
  return (
    <>
      <UnsentList
        waiting={{ ...props.waiting, unsent: shown }}
        edit={{ open: text === '', take: edit }}
      />
      <form
        className="composer"
        onSubmit={(event) => {
          event.preventDefault();
          const said = text.trim();
          if (said === '') return;
          send(said);
          field.current?.focus();
        }}
      >
        <input
          ref={field}
          placeholder={label}
          aria-label={label}
          value={text}
          onChange={(event) => {
            setText(event.target.value);
          }}
        />
        <button type="submit" className="btn btn--primary btn--sm">
          Send
        </button>
      </form>
    </>
  );
}

/** Marks it; false where that was not taken, and the next look tries it again. */
type Mark = () => void | Promise<boolean>;

export function Conversation(props: {
  /** The conversation's key: a teammate's person id or a group's id. */
  readonly id: string;
  /** Whom the composer says it messages: the teammate's short name or the group's name. */
  readonly to: string;
  readonly thread: TeamConversation | undefined;
  readonly me: string;
  /** Null where the reader keeps no read marker: a group they have left. */
  readonly onRead: (() => void) | null;
  /** What seeing the newest message now marks, and the mark; null as `onRead` is. */
  readonly seen?: { readonly receipt: string; readonly mark: Mark } | null;
  /** Null where the reader may not send: a group they have left. */
  readonly onSend: ((body: string) => void) | null;
  readonly waiting: Waiting;
}): ReactElement {
  const messages = props.thread?.messages ?? [];
  const scroller = useRef<HTMLDivElement>(null);
  // To the end of the scroller, never to a measured message position.
  useEffect(() => {
    const box = scroller.current;
    if (box !== null) box.scrollTop = box.scrollHeight;
  }, [messages.length, props.id]);
  const { onRead, seen = null } = props;
  const look = useSeen(scroller, messages.at(-1)?.id ?? null, seen?.receipt ?? null, () =>
    seen?.mark(),
  );
  const click = (): void => {
    if (!look()) onRead?.();
  };
  return (
    <>
      {/* A click into the conversation reads it; by keyboard the face and the composer do. */}
      {/* oxlint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions */}
      <div className="tmc__scroll" ref={scroller} onClick={onRead === null ? undefined : click}>
        <div className="thread">
          {messages.map((message) => (
            <Message key={message.id} message={message} me={props.me} />
          ))}
        </div>
      </div>
      {props.onSend === null ? (
        <UnsentList waiting={props.waiting} edit={null} />
      ) : (
        <Composer key={props.id} to={props.to} onSend={props.onSend} waiting={props.waiting} />
      )}
    </>
  );
}
