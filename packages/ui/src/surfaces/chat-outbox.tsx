// SPDX-License-Identifier: AGPL-3.0-only
import { useEffect, useState, type ReactElement } from 'react';
import type { ChatBinding, Unsent } from '../state/team.ts';

/** A conversation's unsent words and what the reader may do with them. */
export interface Waiting {
  readonly unsent: readonly Unsent[];
  readonly onResend: (id: string) => void;
  readonly onDiscard: (id: string) => void;
  /** A plain composer hands replies and picked mentions back to Chat. */
  readonly chatHref?: (one: Unsent) => string | null;
}

const SAID: Readonly<Record<Unsent['state'], string>> = {
  sending: 'Sending…',
  refused: 'Not sent: refused.',
  unanswered: 'Not sent: no answer yet.',
};
/** Where nothing can be sent again, nothing will settle a send that got no answer. */
const UNSETTLED = 'No answer came back. It may have been sent.';

function needsChat(waiting: Waiting, one: Unsent): boolean {
  return (
    waiting.chatHref !== undefined &&
    (one.parentId !== undefined || (one.mentions?.length ?? 0) > 0)
  );
}

type Edit = { readonly open: boolean; readonly take: (one: Unsent) => void };

function correction(waiting: Waiting, edit: Edit | null, one: Unsent): ReactElement | null {
  if (one.state !== 'refused' || edit === null) return null;
  if (needsChat(waiting, one)) {
    const href = waiting.chatHref?.(one);
    return href && edit.open ? (
      <a className="btn btn--sm" data-unsent-chat href={href}>
        Edit in Chat
      </a>
    ) : null;
  }
  return (
    <button
      type="button"
      className="btn btn--sm"
      data-unsent-edit
      disabled={!edit.open}
      onClick={() => edit.take(one)}
    >
      Edit
    </button>
  );
}

/**
 * `edit` is null where nothing can be written: a group the reader has left.
 * `resend` is false where the words are only there to copy or discard.
 */
export function UnsentList(props: {
  readonly waiting: Waiting;
  readonly edit: Edit | null;
  readonly resend?: boolean;
}): ReactElement | null {
  const { unsent, onResend, onDiscard } = props.waiting;
  const { edit, resend = true } = props;
  if (unsent.length === 0) return null;
  return (
    <ul className="tmc__unsent" aria-label="Not sent">
      {unsent.map((one) => (
        <li key={one.id} data-unsent={one.state}>
          <p data-unsent-words>{one.body}</p>
          <span className="tmc__why">
            {!resend && one.state === 'unanswered' ? UNSETTLED : SAID[one.state]}
          </span>
          {resend && one.state === 'unanswered' ? (
            <button
              type="button"
              className="btn btn--sm"
              data-unsent-resend
              onClick={() => onResend(one.id)}
            >
              Resend
            </button>
          ) : null}
          {correction(props.waiting, edit, one)}
          {one.state === 'sending' ? null : (
            <button
              type="button"
              className="btn btn--sm"
              data-unsent-discard
              onClick={() => onDiscard(one.id)}
            >
              Discard
            </button>
          )}
        </li>
      ))}
    </ul>
  );
}

/** The words this composer last sent, and the unsent entries already there when it did. */
interface Sent {
  readonly said: string;
  readonly before: ReadonlySet<string>;
}

/**
 * The composer's box and the unsent entry it holds: a send of its own with no
 * answer, or refused words taken back by Edit.
 */
export function useBox(
  waiting: Waiting,
  onSend: (body: string, bindings: readonly ChatBinding[]) => void,
  draft?: { readonly body: string; readonly held: Unsent | null },
) {
  const [text, setText] = useState(draft?.body ?? '');
  const [held, setHeld] = useState<Unsent | null>(draft?.held ?? null);
  const [sent, setSent] = useState<Sent | null>(null);
  const { unsent, onResend, onDiscard } = waiting;
  // The held entry as the outbox has it now: its state moves on after a Resend.
  const now = held === null ? undefined : unsent.find((one) => one.id === held.id);
  const take = (one: Unsent): void => {
    if (needsChat(waiting, one)) return;
    setText(one.body);
    setHeld(one);
  };
  useEffect(() => {
    const mine =
      sent === null
        ? undefined
        : unsent.find((one) => one.body === sent.said && !sent.before.has(one.id));
    if (mine !== undefined && mine.state !== 'sending') {
      setSent(null);
      if (mine.state === 'unanswered' && text === '') {
        take(mine);
      }
    }
    // Refused words emptied out of the box go back to the list, Edit and all.
    if (now?.state === 'refused' && text === '') setHeld(null);
    if (held !== null && now === undefined) {
      setHeld(null);
      if (text === held.body) setText('');
    }
  }, [unsent, sent, held, now, text]);
  const send = (said: string, selected: readonly ChatBinding[] = []): void => {
    if ((now?.state === 'unanswered' || now?.state === 'sending') && said === now.body) {
      onResend(now.id);
      return;
    }
    if (now?.state === 'refused') onDiscard(now.id);
    setHeld(null);
    setSent({ said, before: new Set(unsent.map((one) => one.id)) });
    onSend(said, selected);
    setText('');
  };
  const shown = unsent.filter((one) => one.id !== now?.id || one.state !== 'refused');
  return { text, setText, held, take, send, shown };
}
