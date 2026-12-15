// SPDX-License-Identifier: AGPL-3.0-only
import { useState, type KeyboardEvent, type ReactElement } from 'react';
import { Avatar, useStaffProfiles } from '@launchastro/ui';
import type { TimeEntryView } from '../../../../../packages/core-wire/src/index.ts';
import type { OperationsClient } from '../../operations/client.ts';
import { useSignedInName } from '../../app-state.ts';
import { useCommand } from '../../records/use-command.ts';
import { useHeldOperations, useHoldTaskRead } from './held-operations.ts';
import { noteHold } from './time-note-hold.ts';
import { minutesText } from './time-format.ts';

const loggedOn = (at: string): string =>
  new Date(at).toLocaleDateString('en-AU', {
    day: 'numeric',
    month: 'short',
    timeZone: 'Australia/Brisbane',
  });

type Run = ReturnType<typeof useCommand>['run'];

function NoteBox(props: {
  readonly draft: string;
  readonly onDraft: (next: string) => void;
  readonly onKeyDown: (event: KeyboardEvent<HTMLInputElement>) => void;
}): ReactElement {
  // While the box is open, its save's reread keeps the task page drawn (#1455).
  useHoldTaskRead(true);
  return (
    <input
      className="field__input"
      data-time-note-edit
      aria-label="The entry’s note"
      value={props.draft}
      autoFocus
      onChange={(event) => {
        props.onDraft(event.target.value);
      }}
      onKeyDown={props.onKeyDown}
    />
  );
}

/** Enter or Space on the note's keyboard stop opens its box. */
const opener =
  (open: () => void) =>
  (event: KeyboardEvent<HTMLSpanElement>): void => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    event.preventDefault();
    open();
  };

/** The note, a keyboard stop that opens an inline box: Enter saves, Escape leaves it. */
function EntryNote(props: {
  readonly entry: TimeEntryView;
  readonly run: Run;
  /** A save is out: Enter sends nothing, so it takes no held id either. */
  readonly busy: boolean;
  readonly client: OperationsClient;
  readonly onChanged: () => void;
}): ReactElement {
  const { entry } = props;
  const [draft, setDraft] = useState<string | null>(null);
  const held = useHeldOperations();
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
    if (event.key === 'Escape') setDraft(null);
    if (event.key !== 'Enter' || draft === null) return;
    event.preventDefault();
    if (props.busy) return;
    const body = { entryId: entry.id, note: draft };
    const hold = noteHold(held, body, entry.note, () => props.client.newOperationId());
    props.run(
      () => props.client.mutate('time.set_note', body, { operationId: hold.id }),
      (settlement) => {
        hold.settle(settlement.kind);
        if (settlement.kind !== 'ok') return;
        // Words typed while it was saving are not this answer's to close.
        setDraft((current) => (current === body.note ? null : current));
        props.onChanged();
      },
    );
  };
  if (draft === null) {
    return (
      <span
        className="card__sub"
        role="button"
        tabIndex={0}
        data-time-note={entry.id}
        aria-label="Edit the note"
        onClick={() => {
          setDraft(entry.note);
        }}
        onKeyDown={opener(() => {
          setDraft(entry.note);
        })}
      >
        {entry.note === '' ? 'Add a note' : entry.note}
      </span>
    );
  }
  return <NoteBox draft={draft} onDraft={setDraft} onKeyDown={onKeyDown} />;
}

function EntryRow(props: {
  readonly entry: TimeEntryView;
  readonly busy: boolean;
  readonly run: Run;
  readonly client: OperationsClient;
  readonly onChanged: () => void;
}): ReactElement {
  const { entry } = props;
  const who = useSignedInName();
  const { you } = useStaffProfiles();
  const remove = (): void => {
    props.run(
      () => props.client.mutate('time.delete', { entryId: entry.id }),
      (settlement) => {
        if (settlement.kind === 'ok') props.onChanged();
      },
    );
  };
  return (
    <li className="sb__step" data-time-entry={entry.id}>
      {who === null ? <span aria-hidden="true" /> : <Avatar name={who} personId={you} />}
      <span className="sb__step-title">{loggedOn(entry.startedAt)}</span>
      <EntryNote {...props} />
      <span className="ttime__duration">
        {entry.minutes === null ? 'Running' : minutesText(entry.minutes)}
      </span>
      {entry.minutes === null ? null : (
        <button
          type="button"
          className="row-remove"
          aria-label="Delete time entry"
          title="Delete time entry"
          data-time-delete={entry.id}
          disabled={props.busy}
          onClick={remove}
        >
          ×
        </button>
      )}
    </li>
  );
}

/** What was typed, as `time.log`, which the server parses; a lost answer's id is kept for the same box. */

export function TimeEntries(props: {
  readonly entries: readonly TimeEntryView[];
  readonly busy: boolean;
  readonly run: Run;
  readonly client: OperationsClient;
  readonly onChanged: () => void;
}): ReactElement {
  return (
    <ul className="sb__steps">
      {props.entries.map((entry) => (
        <EntryRow key={entry.id} {...props} entry={entry} />
      ))}
    </ul>
  );
}
