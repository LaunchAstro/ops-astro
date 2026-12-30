// SPDX-License-Identifier: AGPL-3.0-only
import { useEffect, useRef, useState } from 'react';
import { ChatMessages } from './ChatMessages.tsx';
import { ChatComposer } from './ChatComposer.tsx';
import type { TeamMessage } from '../state/team.ts';
import type { ChatThreadProps } from './chat-thread-props.ts';
import { useMessagesSeen } from './use-messages-seen.ts';

export function useThread(props: ChatThreadProps) {
  const [opened, setOpened] = useState<string | null>(null);
  const host = useRef<HTMLElement>(null);
  const previous = useRef<string | null>(null);
  const id = props.threadId === undefined ? opened : props.threadId;
  const root = props.messages.find((m) => m.id === id && !m.parentId);
  const open = (next: string | null): void => {
    setOpened(next);
    props.onThread?.(next);
  };
  useEffect(() => {
    if (root === undefined && previous.current !== null) {
      const closedId = previous.current;
      const button = [
        ...(host.current?.querySelectorAll<HTMLElement>('[data-thread-root]') ?? []),
      ].find((el) => el.dataset['threadRoot'] === closedId);
      button?.focus();
    }
    previous.current = root?.id ?? null;
  }, [root?.id]);
  return { host, root, open };
}

export function replyCounts(messages: readonly TeamMessage[]): ReadonlyMap<string, number> {
  const counts = new Map<string, number>();
  for (const message of messages) {
    if (message.parentId) counts.set(message.parentId, (counts.get(message.parentId) ?? 0) + 1);
  }
  return counts;
}

function usePanel(rootId: string, target: string | null, count: number) {
  const panel = useRef<HTMLElement>(null);
  const reached = useRef<string | null>(null);
  useEffect(() => {
    panel.current?.querySelector<HTMLButtonElement>('button')?.focus();
  }, [rootId]);
  // Once for each linked reply. `count` brings back the look for one not here yet.
  useEffect(() => {
    if (target === null) reached.current = null;
    if (target === null || reached.current === target) return;
    const element = [
      ...(panel.current?.querySelectorAll<HTMLElement>('[data-message]') ?? []),
    ].find((el) => el.dataset['message'] === target);
    if (element === undefined) return;
    reached.current = target;
    element.scrollIntoView({ block: 'center' });
  }, [target, rootId, count]);
  return panel;
}

function ThreadComposer({
  props,
  rootId,
}: {
  readonly props: ChatThreadProps;
  readonly rootId: string;
}) {
  return (
    <>
      {props.canSend ? (
        <ChatComposer
          {...props}
          key={rootId}
          reply={props.replyDrafts && { rootId, drafts: props.replyDrafts }}
          name="thread"
          waiting={{
            ...props.waiting,
            unsent: props.waiting.unsent.filter((one) => one.parentId === rootId),
          }}
          onSend={(body, mentions = []) => props.onSend(body, mentions, rootId)}
        />
      ) : null}
    </>
  );
}

export function ChatThread({
  props,
  root,
  onClose,
  onCopy,
}: {
  readonly props: ChatThreadProps;
  readonly root: TeamMessage;
  readonly onClose: () => void;
  readonly onCopy: (id: string) => void;
}) {
  const messages = [root, ...props.messages.filter((m) => m.parentId === root.id)];
  const panel = usePanel(root.id, props.target, messages.length);
  useMessagesSeen(panel, props, messages, root.id);
  return (
    <aside
      className="chat-thread"
      ref={panel}
      aria-label="Thread"
      onKeyDown={(event) => {
        if (event.key === 'Escape' && !event.defaultPrevented) {
          event.preventDefault();
          onClose();
        }
      }}
    >
      <header className="chead">
        <button
          type="button"
          className="btn btn--ghost"
          aria-label="Back to conversation"
          onClick={onClose}
        >
          Back
        </button>
        <h2>Thread</h2>
      </header>
      <div className="feed" role="region" aria-label="Thread messages" tabIndex={0}>
        <ChatMessages {...props} messages={messages} onCopy={onCopy} />
      </div>
      <ThreadComposer props={props} rootId={root.id} />
    </aside>
  );
}
