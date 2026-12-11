// SPDX-License-Identifier: AGPL-3.0-only
//
// A client card's facts edited in place (MP-7-8; DOCK.md CR-04): the
// pencil turns every fact into its box where it stands, drawn by its format;
// Save sends the lines that changed as one `record.update` against the
// revision the record was read at, so one save is one version, and Cancel
// throws them away. Someone else's save meanwhile is refused as stale in the
// server's words and nothing is written. One set of changes is one attempt:
// an answer lost on the way keeps its `operationId` until an answer comes
// back, so Save again replays rather than writing twice. While a save is on
// its way the boxes take no typing, so nothing typed after it is dropped.

import { useRef, useState, type ReactElement } from 'react';
import type {
  ClientRecordView,
  RecordFieldView,
  TeamMemberView,
} from '../../../../../packages/core-wire/src/index.ts';
import { isUnavailable, type OperationsClient } from '../../operations/client.ts';
import { useCommand } from '../../records/use-command.ts';
import { draftOf } from './record-values.tsx';

const INPUT_TYPE: Partial<Record<RecordFieldView['format'], string>> = {
  email: 'email',
  phone: 'tel',
  date: 'date',
};

export interface FactBoxProps {
  readonly field: RecordFieldView;
  readonly value: string;
  readonly team: readonly TeamMemberView[];
  readonly disabled: boolean;
  readonly onChange: (value: string) => void;
  /** The id of a list of values offered as the box is typed in. */
  readonly offers?: string | undefined;
}

/** A choice of fixed options: yes or no, or a team member. */
function ChoiceBox(props: FactBoxProps & { readonly id: string }): ReactElement {
  const options =
    props.field.format === 'flag'
      ? [
          { value: 'true', name: 'Yes' },
          { value: 'false', name: 'No' },
        ]
      : props.team.map((person) => ({ value: person.personId, name: person.name }));
  return (
    <select
      className="tf"
      id={props.id}
      aria-label={props.field.label}
      value={props.value}
      disabled={props.disabled}
      onChange={(event) => {
        props.onChange(event.target.value);
      }}
    >
      <option value="">Not set</option>
      {options.map((option) => (
        <option key={option.value} value={option.value}>
          {option.name}
        </option>
      ))}
    </select>
  );
}

/** A box typed into: long text as a text area, the rest as one line of their kind. */
function TypedBox(props: FactBoxProps & { readonly id: string }): ReactElement {
  const { field, id, value, disabled } = props;
  const change = (event: { readonly target: { readonly value: string } }): void => {
    props.onChange(event.target.value);
  };
  if (field.format === 'long_text') {
    return (
      <textarea
        className="tf"
        id={id}
        aria-label={field.label}
        rows={3}
        value={value}
        disabled={disabled}
        onChange={change}
      />
    );
  }
  const numeric = field.format === 'money' || field.format === 'number';
  return (
    <input
      className="tf"
      id={id}
      aria-label={field.label}
      type={INPUT_TYPE[field.format] ?? 'text'}
      inputMode={numeric ? 'decimal' : field.format === 'url' ? 'url' : undefined}
      list={props.offers}
      autoComplete={props.offers === undefined ? undefined : 'off'}
      value={value}
      disabled={disabled}
      onChange={change}
    />
  );
}

/** One fact's box, where the fact stands; its id is `client-field-<key>`. */
export function FactBox(props: FactBoxProps): ReactElement {
  const id = `client-field-${props.field.key}`;
  const choice = props.field.format === 'flag' || props.field.format === 'person';
  return choice ? <ChoiceBox {...props} id={id} /> : <TypedBox {...props} id={id} />;
}

type Sent = string | boolean | null;

/** A box's text as the value `record.update` takes: null to clear, a yes-or-no as true or false. */
function sentOf(field: RecordFieldView, draft: string): Sent {
  if (draft.trim() === '') return null;
  if (field.format === 'flag') return draft === 'true';
  return draft;
}

/** The lines whose box differs from the record, each as the value it sends. */
function changedFields(
  record: ClientRecordView,
  drafts: Readonly<Record<string, string>>,
): Readonly<Record<string, Sent>> {
  return Object.fromEntries(
    record.fields
      .filter((field) => (drafts[field.key] ?? '') !== draftOf(field.value))
      .map((field) => [field.key, sentOf(field, drafts[field.key] ?? '')]),
  );
}

export interface FactEdit {
  /** Each field's box text, by key. */
  readonly drafts: Readonly<Record<string, string>>;
  readonly setDraft: (key: string, value: string) => void;
  /** A save is on its way: the boxes take no typing. */
  readonly busy: boolean;
  /** The server's words for the last refused save, or null. */
  readonly because: string | null;
  /** Send the changed lines as one version; with none changed, close without sending. */
  readonly save: () => void;
}

/** The card's boxes for `record`, and Save: the changed lines as one `record.update`, or nothing. */
export function useFactEdit(
  client: OperationsClient,
  initialRecord: ClientRecordView,
  onSaved: () => void,
): FactEdit {
  // A background read must not replace this draft's comparison or save revision.
  const [record] = useState(initialRecord);
  const [drafts, setDrafts] = useState<Readonly<Record<string, string>>>(() =>
    Object.fromEntries(record.fields.map((field) => [field.key, draftOf(field.value)])),
  );
  const { busy, because, run } = useCommand();
  // The attempt these changes are, kept until it is answered (one intent, one id).
  const attempt = useRef<{ readonly sent: string; readonly operationId: string } | null>(null);
  const save = (): void => {
    if (busy) return;
    const changed = changedFields(record, drafts);
    if (Object.keys(changed).length === 0) {
      onSaved();
      return;
    }
    const sent = JSON.stringify([record.revision, changed]);
    const operationId =
      attempt.current?.sent === sent ? attempt.current.operationId : client.newOperationId();
    attempt.current = { sent, operationId };
    run(
      async () => {
        const answer = await client.mutate(
          'record.update',
          { recordId: record.recordId, fields: changed },
          { operationId, expectedRevision: record.revision },
        );
        if (!isUnavailable(answer)) attempt.current = null;
        return answer;
      },
      (settlement) => {
        if (settlement.kind === 'ok') onSaved();
      },
    );
  };
  return {
    drafts,
    setDraft: (key, value) => {
      setDrafts((now) => ({ ...now, [key]: value }));
    },
    busy,
    because,
    save,
  };
}
