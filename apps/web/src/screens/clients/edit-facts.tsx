// SPDX-License-Identifier: AGPL-3.0-only
//
// A client record's edit mode (#2642, MP-7-8): every field's box at once,
// drawn by its format; Save sends the lines that changed as one
// `record.update` against the revision the record was read at, Cancel throws
// them away. One set of changes is one attempt: an answer lost on the way
// keeps its `operationId` until an answer comes back, so Save again replays
// rather than writing twice.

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

function FieldBox(props: {
  readonly field: RecordFieldView;
  readonly value: string;
  readonly team: readonly TeamMemberView[];
  readonly onChange: (value: string) => void;
}): ReactElement {
  const { field } = props;
  const id = `client-field-${field.key}`;
  const change = (event: { readonly target: { readonly value: string } }): void => {
    props.onChange(event.target.value);
  };
  let box: ReactElement;
  if (field.format === 'person') {
    box = (
      <select className="tf" id={id} value={props.value} onChange={change}>
        <option value="">Not set</option>
        {props.team.map((person) => (
          <option key={person.personId} value={person.personId}>
            {person.name}
          </option>
        ))}
      </select>
    );
  } else if (field.format === 'long_text') {
    box = <textarea className="tf" id={id} rows={3} value={props.value} onChange={change} />;
  } else {
    const numeric = field.format === 'money' || field.format === 'number';
    box = (
      <input
        className="tf"
        id={id}
        type={INPUT_TYPE[field.format] ?? 'text'}
        inputMode={numeric ? 'decimal' : field.format === 'url' ? 'url' : undefined}
        value={props.value}
        onChange={change}
      />
    );
  }
  return (
    <div className="tf__row" data-field={field.key}>
      <label className="tf__k" htmlFor={id}>
        {field.label}
      </label>
      {box}
    </div>
  );
}

/** The lines whose box differs from the record: their typed value, or null to clear. */
function changedFields(
  record: ClientRecordView,
  drafts: Readonly<Record<string, string>>,
): Readonly<Record<string, string | null>> {
  return Object.fromEntries(
    record.fields
      .filter((field) => (drafts[field.key] ?? '') !== draftOf(field.value))
      .map((field) => [
        field.key,
        (drafts[field.key] ?? '').trim() === '' ? null : (drafts[field.key] ?? null),
      ]),
  );
}

/** Save: the changed lines as one `record.update`, one operation id per set of changes until answered. */
function useSave(
  client: OperationsClient,
  record: ClientRecordView,
  changed: Readonly<Record<string, string | null>>,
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
  const { record } = props;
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
