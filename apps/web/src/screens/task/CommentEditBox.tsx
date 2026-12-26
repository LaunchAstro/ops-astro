// SPDX-License-Identifier: AGPL-3.0-only
import { useEffect, useRef, type KeyboardEvent, type ReactElement } from 'react';
/**
 * The box a row's words are edited in, showing `body` and handing each
 * keystroke up. It hands back the new words, or null when nothing is to be
 * stored: Esc, words the same as the stored ones (`saved`), or an emptied box.
 *
 * Leaving the box stores the words, until the server has said the message
 * changed elsewhere (`stale`): then the message is shown as it now reads, and
 * only Save over it, or its key, replaces the newer words (#3795).
 */
export function EditBox(props: {
  readonly saved: string;
  readonly body: string;
  readonly busy: boolean;
  readonly stale: boolean;
  readonly onText: (body: string) => void;
  readonly onDone: (next: string | null) => void;
}): ReactElement {
  const end = useEndOnce(props);
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>): void => {
    if (event.key === 'Escape') {
      event.preventDefault();
      end(null);
      return;
    }
    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      end(props.body);
    }
  };
  return (
    <>
      <textarea
        className="input"
        aria-label="Edit your message"
        data-comment-edit=""
        rows={3}
        readOnly={props.busy}
        aria-busy={props.busy}
        // oxlint-disable-next-line jsx-a11y/no-autofocus -- the pencil was pressed to write here
        autoFocus
        value={props.body}
        onKeyDown={onKeyDown}
        onBlur={() => (props.stale ? undefined : end(props.body))}
        onChange={(event) => {
          props.onText(event.target.value);
        }}
      />
      {props.stale ? (
        <NewerWords
          saved={props.saved}
          busy={props.busy}
          onSave={() => end(props.body)}
          onKeep={() => end(null)}
        />
      ) : null}
    </>
  );
}

/**
 * Esc or a commit ends the edit once; the blur that can follow the box leaving
 * the page must not end it a second time. A refusal reopens it.
 */
function useEndOnce(props: {
  readonly saved: string;
  readonly busy: boolean;
  readonly onDone: (next: string | null) => void;
}): (next: string | null) => void {
  const ended = useRef(false);
  useEffect(() => {
    if (!props.busy) ended.current = false;
  }, [props.busy]);
  return (next) => {
    if (ended.current || props.busy) return;
    ended.current = true;
    props.onDone(next === null || next.trim() === '' || next === props.saved ? null : next);
  };
}

/** The message as it now reads, and the choice between it and the words typed. */
function NewerWords(props: {
  readonly saved: string;
  readonly busy: boolean;
  readonly onSave: () => void;
  readonly onKeep: () => void;
}): ReactElement {
  return (
    <div role="group" aria-label="This message has changed" data-comment-newer="">
      <p className="card__sub">This message was changed elsewhere. It now reads:</p>
      <p className="card__body">{props.saved}</p>
      <button
        type="button"
        className="btn btn--secondary"
        data-newer="save"
        disabled={props.busy}
        onClick={props.onSave}
      >
        Save my words over it
      </button>
      <button
        type="button"
        className="btn btn--ghost"
        data-newer="keep"
        disabled={props.busy}
        onClick={props.onKeep}
      >
        Keep it as it is
      </button>
    </div>
  );
}
