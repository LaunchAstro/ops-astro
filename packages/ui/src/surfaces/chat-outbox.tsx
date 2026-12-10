// SPDX-License-Identifier: AGPL-3.0-only
import { useEffect, useState, type ReactElement } from 'react';
import type { Unsent } from '../state/team.ts';

/** A conversation's unsent words and what the reader may do with them. */
export interface Waiting {
  readonly unsent: readonly Unsent[];
  readonly onResend: (id: string) => void;
  readonly onDiscard: (id: string) => void;
}

const SAID: Readonly<Record<Unsent['state'], string>> = {
  sending: 'Sending…',
  refused: 'Not sent: refused.',
  unanswered: 'Not sent: no answer yet.',
};

/** `edit` is null where nothing can be written: a group the reader has left. */
export function UnsentList(props: {
  readonly waiting: Waiting;
  readonly edit: { readonly open: boolean; readonly take: (one: Unsent) => void } | null;
}): ReactElement | null {
  const { unsent, onResend, onDiscard } = props.waiting;
  const { edit } = props;
  if (unsent.length === 0) return null;
  return (
    <ul className="tmc__unsent" aria-label="Not sent">
      {unsent.map((one) => (
        <li key={one.id} data-unsent={one.state}>
          <p data-unsent-words>{one.body}</p>
          <span className="tmc__why">{SAID[one.state]}</span>
          {one.state === 'unanswered' ? (
            <button
              type="button"
              className="btn btn--sm"
              data-unsent-resend
              onClick={() => onResend(one.id)}
            >
              Resend
            </button>
          ) : null}
          {one.state === 'refused' && edit !== null ? (
            <button
              type="button"
              className="btn btn--sm"
              data-unsent-edit
              disabled={!edit.open}
              onClick={() => edit.take(one)}
            >
              Edit
            </button>
          ) : null}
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
  onSend: (body: string, mentions?: readonly string[]) => void,
) {
  const [text, setText] = useState('');
  const [mentions, setMentions] = useState<readonly string[]>([]);
  const [held, setHeld] = useState<Unsent | null>(null);
  const [sent, setSent] = useState<Sent | null>(null);
  const { unsent, onResend, onDiscard } = waiting;
  // The held entry as the outbox has it now: its state moves on after a Resend.
  const now = held === null ? undefined : unsent.find((one) => one.id === held.id);
  const take = (one: Unsent): void => {
    setText(one.body);
    setMentions(one.mentions ?? []);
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
  const send = (said: string, selected: readonly string[] = mentions): void => {
    if ((now?.state === 'unanswered' || now?.state === 'sending') && said === now.body) {
      onResend(now.id);
      return;
    }
    if (now?.state === 'refused') onDiscard(now.id);
    setHeld(null);
    setSent({ said, before: new Set(unsent.map((one) => one.id)) });
    onSend(said, selected);
    setMentions([]);
    setText('');
  };
  const shown = unsent.filter((one) => one.id !== now?.id || one.state !== 'refused');
  return { text, setText, mentions, setMentions, take, send, shown };
}
