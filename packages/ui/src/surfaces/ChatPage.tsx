// SPDX-License-Identifier: AGPL-3.0-only
import { useEffect, useRef, useState, type ReactElement } from 'react';
import { createPortal } from 'react-dom';
import { usePageTitle, usePageToolbar } from './PageToolbar.tsx';
import { Avatar } from '../kit/marks.tsx';
import { Button } from '../kit/controls.tsx';
import { Icon } from '../primitives/Icon.tsx';
import { ChatComposer } from './ChatComposer.tsx';
import { UnsentList } from './chat-outbox.tsx';
import { ChatMessages, useOpeningBoundary } from './ChatMessages.tsx';
import { ChatThread, replyCounts, useThread } from './ChatThread.tsx';
import type { ChatThreadProps } from './chat-thread-props.ts';
import { Toast } from './ChatDialog.tsx';
import { useMessagesSeen } from './use-messages-seen.ts';

export interface ChatPageProps extends ChatThreadProps {
  readonly kind: 'direct' | 'group' | 'channel';
  readonly about?: string | null;
  readonly startedBy?: string | null;
  readonly createdAt?: string | null;
  readonly onDescription?: (() => void) | null;
  readonly onRead: () => void | Promise<boolean>;
  readonly onPeople: (() => void) | null;
  readonly copyLink: (id: string) => Promise<void>;
}

const recipient = (props: ChatPageProps) =>
  props.kind === 'direct' ? props.people.find((one) => one.personId !== props.me) : undefined;

function ChatMembers(props: ChatPageProps) {
  if (props.people.length === 0 && props.onPeople === null) return null;
  return (
    <Button
      variant="ghost"
      onClick={props.onPeople ?? undefined}
      disabled={props.onPeople === null}
      reason="Only a channel manager can change its members"
    >
      <span className="avs">
        {props.people.slice(0, 3).map((one) => (
          <Avatar key={one.personId} name={one.name} personId={one.personId} decorative />
        ))}
      </span>
      {props.people.length} members
    </Button>
  );
}

function ChatHeader(props: ChatPageProps): ReactElement {
  const titleHost = usePageTitle();
  const toolsHost = usePageToolbar();
  const person = recipient(props);
  const title = (
    <span className="chead__name">
      {props.kind === 'direct' ? (
        <Avatar name={props.name} personId={person?.personId} decorative />
      ) : props.kind === 'channel' ? (
        '#'
      ) : (
        <Icon name="lock" />
      )}
      <span className="chead__text" title={props.name}>
        {props.name}
      </span>
      {person?.away === null || person?.away === undefined ? null : (
        <span className="chip chip--soft">Away</span>
      )}
    </span>
  );
  const people = <ChatMembers {...props} />;
  if (titleHost !== null && toolsHost !== null)
    return (
      <>
        {createPortal(title, titleHost)}
        {createPortal(people, toolsHost)}
      </>
    );
  return (
    <header className="chead">
      <h2>{title}</h2>
      {people}
    </header>
  );
}

function ChatIntro(props: ChatPageProps): ReactElement {
  return (
    <div className="intro">
      {props.kind === 'direct' ? (
        <Avatar
          kind="person-large"
          name={props.name}
          personId={recipient(props)?.personId}
          decorative
        />
      ) : (
        <div className="intro__icon">{props.kind === 'group' ? <Icon name="lock" /> : '#'}</div>
      )}
      <h2 className="intro__name">
        {props.kind === 'direct' ? '' : '#'}
        {props.name}
      </h2>
      <p className="intro__meta">
        {props.kind === 'direct'
          ? 'Only the two of you can read them.'
          : `This is the very beginning of #${props.name}`}
      </p>
      {props.kind === 'direct' ? null : (
        <>
          {props.about ? <p className="intro__about">{props.about}</p> : null}
          {props.onDescription ? (
            <Button variant="ghost" onClick={props.onDescription}>
              Edit description
            </Button>
          ) : null}
          {props.startedBy && props.createdAt ? (
            <p className="intro__meta">
              Started by {props.startedBy} on{' '}
              {new Intl.DateTimeFormat('en-AU', { dateStyle: 'long' }).format(
                new Date(props.createdAt),
              )}
            </p>
          ) : null}
        </>
      )}
      {props.onPeople === null ? null : (
        <div className="intro__acts">
          <Button variant="ghost" icon="plus" onClick={props.onPeople}>
            Add people
          </Button>
        </div>
      )}
    </div>
  );
}

function scrollFeed(
  region: HTMLDivElement,
  target: string | null,
  placed: boolean,
  pinned: boolean,
): void {
  const message =
    target === null
      ? null
      : [...region.querySelectorAll<HTMLElement>('[data-message]')].find(
          (element) => element.dataset['message'] === target,
        );
  if (message === null || message === undefined) {
    if (!placed) {
      const line = region.querySelector<HTMLElement>('.day--new');
      if (line === null) region.scrollTop = region.scrollHeight;
      else line.scrollIntoView({ block: 'center' });
    } else if (pinned) region.scrollTop = region.scrollHeight;
  } else message.scrollIntoView({ block: 'center' });
}

function useFeed(props: ChatPageProps) {
  const feed = useRef<HTMLDivElement>(null);
  const placed = useRef(false);
  const previousTarget = useRef<string | null>(null);
  const pinned = useRef(true);
  useEffect(() => {
    if (feed.current === null) return;
    const target = props.target === previousTarget.current ? null : props.target;
    previousTarget.current = props.target;
    scrollFeed(feed.current, target, placed.current, pinned.current);
    placed.current = true;
  }, [props.target, props.messages.length]);
  const onScroll = (): void => {
    const region = feed.current;
    if (region !== null)
      pinned.current = region.scrollHeight - region.scrollTop - region.clientHeight < 40;
  };
  return { feed, onScroll };
}

function useCopy(copyLink: ChatPageProps['copyLink']) {
  const [notice, setNotice] = useState<string | null>(null);
  useEffect(() => {
    if (notice === null) return;
    const timer = setTimeout(() => setNotice(null), 4000);
    return () => clearTimeout(timer);
  }, [notice]);
  const copy = (id: string): void => {
    void copyLink(id)
      .then(() => setNotice('Link copied.'))
      .catch(() => setNotice('The link could not be copied.'));
  };
  return { notice, copy };
}

function MainComposer(props: ChatPageProps): ReactElement {
  return props.canSend ? (
    <ChatComposer
      {...props}
      waiting={{ ...props.waiting, unsent: props.waiting.unsent.filter((one) => !one.parentId) }}
      name={props.kind === 'direct' ? props.name : `#${props.name}`}
    />
  ) : (
    <>
      {/* Replies too: their own composer is gone with the membership. */}
      <UnsentList waiting={props.waiting} edit={null} resend={false} />
      <p className="field__hint">You left this channel.</p>
    </>
  );
}

function MainFeed(
  props: ChatPageProps & {
    readonly onReply: (id: string) => void;
    readonly onCopy: (id: string) => void;
  },
) {
  const { feed, onScroll } = useFeed(props);
  const opening = useOpeningBoundary(props);
  return (
    <div
      className="feed"
      ref={feed}
      tabIndex={0}
      role="region"
      aria-label="Messages"
      onClick={props.onRead}
      onScroll={onScroll}
    >
      <ChatIntro {...props} />
      <ChatMessages
        {...props}
        name={props.kind === 'direct' ? props.name : `#${props.name}`}
        {...opening}
        messages={props.messages.filter((one) => !one.parentId)}
        replyCounts={replyCounts(props.messages)}
      />
    </div>
  );
}

/** A click or a focus marks what is on screen; `look` answers false in a browser that cannot tell. */
function useReadEvents(props: ChatPageProps, look: () => boolean) {
  // A pointer can focus the feed, finish marking and then click before the list returns.
  const tail = JSON.stringify([props.messages.at(-1)?.id, props.messages.at(-1)?.at]);
  const focused = useRef<{ tail: string } | null>(null);
  const focus = (): void => {
    if (look()) return;
    const attempt = { tail };
    focused.current = attempt;
    void props.onRead()?.then((marked) => {
      if (!marked && focused.current === attempt) focused.current = null;
      return marked;
    });
  };
  const reset = (): void => {
    focused.current = null;
  };
  const click = (): void => {
    if (look()) return;
    if (focused.current?.tail !== tail) void props.onRead();
    reset();
  };
  return { focus, click, reset };
}

export function ChatPage(props: ChatPageProps): ReactElement {
  const thread = useThread(props);
  // The feed is drawn before the thread, so a thread's root is found in the feed.
  const own = props.messages.filter((one) => !one.parentId);
  const look = useMessagesSeen(thread.host, props, own, null);
  const { focus, click, reset } = useReadEvents(props, look);
  const { notice, copy } = useCopy(props.copyLink);
  return (
    <section
      ref={thread.host}
      className={`chat-page${thread.root === undefined ? '' : ' chat-page--thread'}`}
      aria-label={`Conversation: ${props.name}`}
      onFocusCapture={focus}
      onPointerDownCapture={reset}
      onBlurCapture={reset}
    >
      <ChatHeader {...props} />
      <div className="chat-body">
        <div className="chat-main">
          <MainFeed {...props} onRead={click} onReply={thread.open} onCopy={copy} />
          <MainComposer {...props} />
        </div>
        {thread.root === undefined ? null : (
          <ChatThread
            props={props}
            root={thread.root}
            onClose={() => thread.open(null)}
            onCopy={copy}
          />
        )}
      </div>
      {notice === null ? null : <Toast>{notice}</Toast>}
    </section>
  );
}
