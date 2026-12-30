// SPDX-License-Identifier: AGPL-3.0-only
import { useEffect, useId, useRef, type ReactElement } from 'react';
import {
  MentionInput,
  MentionSuggestions,
  useMentionEditor,
  type MentionPeople,
  type MentionsProps,
} from './internal-task-mentions.tsx';

/**
 * The box a row's words are edited in, showing `body` and handing each
 * keystroke up. It hands back the new words, or null when nothing is to be
 * stored: Esc, an emptied box, or words the same as the stored ones (`saved`)
 * with nobody chosen: somebody chosen is told, though the words end as they were.
 *
 * An at-sign suggests people here as it does in the box a new message is
 * written in (#4061), in a team note. While the list is open, Enter chooses and
 * Esc closes the list alone; Ctrl or Cmd and Enter stores the words either way.
 *
 * Leaving the box stores the words, until the server has said the message
 * changed elsewhere (`stale`): then the message is shown as it now reads, and
 * only Save over it, or its key, replaces the newer words (#3795).
 */
export function EditBox(props: EditBoxProps): ReactElement {
  const end = useEndOnce(props);
  const box = mentionsOf(props, useId(), end);
  const editor = useMentionEditor(box);
  return (
    <>
      <div className="comment-editor">
        <MentionInput {...box} editor={editor} />
        <MentionSuggestions {...box} editor={editor} />
      </div>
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

interface EditBoxProps {
  readonly saved: string;
  readonly body: string;
  /** The people chosen in this edit, and the people there are to choose from. */
  readonly mentions: readonly string[];
  readonly people: MentionPeople;
  /** Whether this message may mention anybody: a team note may. */
  readonly mentioning: boolean;
  readonly busy: boolean;
  readonly stale: boolean;
  readonly onText: (mentions: readonly string[], body: string) => void;
  readonly onDone: (next: string | null) => void;
}

/** What names the box on the page. Spread, as the type of a box's props names no `data-` key. */
const EDIT_MARK = { 'data-comment-edit': '' };

/** The edit box as the mention editor takes it: its own keys, words and marks. */
function mentionsOf(
  props: EditBoxProps,
  id: string,
  end: (next: string | null) => void,
): MentionsProps {
  return {
    people: props.people,
    enabled: props.mentioning && !props.busy,
    id,
    textboxId: `${id}-words`,
    selected: props.mentions,
    body: props.body,
    placeholder: '',
    locked: false,
    clearLocked: false,
    onChange: (ids, body = props.body) => props.onText(ids, body),
    onSend: () => {},
    ownKeys: (event, menu) => {
      if (event.key === 'Escape' && !menu.open) {
        event.preventDefault();
        end(null);
        return true;
      }
      if (event.key !== 'Enter') return false;
      if (!event.ctrlKey && !event.metaKey) return !menu.choosing;
      event.preventDefault();
      end(props.body);
      return true;
    },
    box: {
      'aria-label': 'Edit your message',
      ...EDIT_MARK,
      rows: 3,
      required: false,
      readOnly: props.busy,
      'aria-busy': props.busy,
      autoFocus: true,
      onBlur: () => (props.stale ? undefined : end(props.body)),
    },
  };
}

/**
 * Esc or a commit ends the edit once; the blur that can follow the box leaving
 * the page must not end it a second time. A refusal reopens it.
 */
function useEndOnce(props: {
  readonly saved: string;
  readonly mentions: readonly string[];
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
    const same = next === props.saved && props.mentions.length === 0;
    props.onDone(next === null || next.trim() === '' || same ? null : next);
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
