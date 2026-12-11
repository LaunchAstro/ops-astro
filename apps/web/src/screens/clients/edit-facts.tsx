// SPDX-License-Identifier: AGPL-3.0-only
//
// A client record's edit mode (#2642, MP-7-8): every field's box at once,
// drawn by its format; Save sends the lines that changed as one
// `record.update` against the revision the record was read at, Cancel throws
// them away. One set of changes is one attempt: an answer lost on the way
// keeps its `operationId` until an answer comes back, so Save again replays
// rather than writing twice. While a save is on its way the boxes take no
// typing, so nothing typed after it is dropped when it closes.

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

interface BoxProps {
  readonly field: RecordFieldView;
  readonly value: string;
  readonly team: readonly TeamMemberView[];
  readonly disabled: boolean;
  readonly onChange: (value: string) => void;
}

/** A choice of fixed options: yes or no, or a team member. */
function ChoiceBox(props: BoxProps & { readonly id: string }): ReactElement {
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
function TypedBox(props: BoxProps & { readonly id: string }): ReactElement {
  const { field, id, value, disabled } = props;
  const change = (event: { readonly target: { readonly value: string } }): void => {
    props.onChange(event.target.value);
  };
  if (field.format === 'long_text') {
    return (
      <textarea
        className="tf"
        id={id}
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
      type={INPUT_TYPE[field.format] ?? 'text'}
      inputMode={numeric ? 'decimal' : field.format === 'url' ? 'url' : undefined}
      value={value}
      disabled={disabled}
      onChange={change}
    />
  );
}

function FieldBox(props: BoxProps): ReactElement {
  const { field } = props;
  const id = `client-field-${field.key}`;
  const choice = field.format === 'flag' || field.format === 'person';
  return (
    <div className="tf__row" data-field={field.key}>
      <label className="tf__k" htmlFor={id}>
        {field.label}
      </label>
      {choice ? <ChoiceBox {...props} id={id} /> : <TypedBox {...props} id={id} />}
    </div>
  );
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

/** Save: the changed lines as one `record.update`, one operation id per set of changes until answered. */
function useSave(
  client: OperationsClient,
  record: ClientRecordView,
  changed: Readonly<Record<string, Sent>>,
  onSaved: () => void,
) {
  const { busy, because, run } = useCommand();
  // The attempt these changes are, kept until it is answered (one intent, one id).
  const attempt = useRef<{ readonly sent: string; readonly operationId: string } | null>(null);
  const save = (): void => {
    if (busy || Object.keys(changed).length === 0) return;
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
  return { busy, because, save };
}

/** The server's words for a refused save, then Save and Cancel. */
function SaveBar(props: {
  readonly because: string | null;
  readonly busy: boolean;
  readonly onCancel: () => void;
}): ReactElement {
  return (
    <>
      {props.because === null ? null : (
        <p className="field__error" role="alert">
          {props.because}
        </p>
      )}
      <div className="form__actions">
        <button
          className="btn btn--text btn--sm"
          type="button"
          disabled={props.busy}
          onClick={props.onCancel}
        >
          Cancel
        </button>
        <button className="btn btn--primary btn--sm" type="submit" disabled={props.busy}>
          Save
        </button>
      </div>
    </>
  );
}

/** The fields' boxes, Save and Cancel: the changed lines as one version, or nothing. */
export function EditFacts(props: {
  readonly client: OperationsClient;
  readonly record: ClientRecordView;
  readonly team: readonly TeamMemberView[];
  readonly onSaved: () => void;
  readonly onCancel: () => void;
}): ReactElement {
  // A background read must not replace this draft's comparison or save revision.
  const [record] = useState(props.record);
  const [drafts, setDrafts] = useState<Readonly<Record<string, string>>>(() =>
    Object.fromEntries(record.fields.map((field) => [field.key, draftOf(field.value)])),
  );
  const changed = changedFields(record, drafts);
  const { busy, because, save } = useSave(props.client, record, changed, props.onSaved);
  return (
    <form
      className="taskform"
      data-client-edit
      onSubmit={(event) => {
        event.preventDefault();
        save();
      }}
    >
      <div className="tf__grid">
        {record.fields.map((field) => (
          <FieldBox
            key={field.key}
            field={field}
            team={props.team}
            disabled={busy}
            value={drafts[field.key] ?? ''}
            onChange={(value) => {
              setDrafts((now) => ({ ...now, [field.key]: value }));
            }}
          />
        ))}
      </div>
      <SaveBar because={because} busy={busy} onCancel={props.onCancel} />
    </form>
  );
}
