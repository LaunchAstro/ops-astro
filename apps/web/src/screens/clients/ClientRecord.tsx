// SPDX-License-Identifier: AGPL-3.0-only
//
// ONE CLIENT'S RECORD, walked into from the Clients panel (#2642, MP-7-7 walk,
// MP-7-8 facts and edit mode; CS-7.7). It reads `record.get` and draws every
// field the client type's layout has, in that order, by each field's format,
// so a field the business adds shows with no code change (RC-1, RC-21).
//
// **Edit** is `edit-facts.tsx`'s. A refusal is quoted in the server's words,
// which name the field. Someone else's save meanwhile is refused as stale and
// nothing is written; Cancel reads the record again and shows theirs.
//
// An archived client's record reads and offers no Edit. The panel is keyed on
// the grant (`Clients.tsx`), so after a business or person switch nothing of
// this client stays on screen.

import { useState, type ReactElement } from 'react';
import type {
  ClientRecordView,
  RecordGetResult,
  TeamListResult,
  TeamMemberView,
} from '../../../../../packages/core-wire/src/index.ts';
import { useRead } from '../../data/use-read.ts';
import type { CallResult, OperationsClient } from '../../operations/client.ts';
import { RecordState } from '../../views/record-state.tsx';
import { HistoryOf, ValueOf } from './record-values.tsx';
import { EditFacts } from './edit-facts.tsx';

/** An answer with no record in it is not drawn as one. */
function recordOrUnavailable(answer: CallResult<RecordGetResult>): CallResult<RecordGetResult> {
  if (!('ok' in answer) || Array.isArray(answer.value.record?.fields)) return answer;
  return {
    unavailable: true,
    because: 'The API answered with something this screen could not read.',
  };
}

/** The team, for the owner field; a reader refused the list sees ids as "a former team member". */
function useTeam(client: OperationsClient, grantKey: string): readonly TeamMemberView[] {
  const { state } = useRead<TeamListResult>({
    grantKey,
    run: async () => await client.read<TeamListResult>('team.list', {}),
    deps: [client],
  });
  return state.outcome === 'ready' ? state.value.people : [];
}

function Facts(props: {
  readonly record: ClientRecordView;
  readonly team: readonly TeamMemberView[];
}): ReactElement {
  return (
    <div className="taskform">
      <dl className="tf__grid" data-client-facts>
        {props.record.fields.map((field) => (
          <div className="tf__row" data-field={field.key} key={field.key}>
            <dt className="tf__k">{field.label}</dt>
            <dd className="clbook__fact">
              <ValueOf format={field.format} value={field.value} team={props.team} />
              {field.history === undefined ? null : (
                <HistoryOf
                  label={field.label}
                  format={field.format}
                  history={field.history}
                  team={props.team}
                />
              )}
            </dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

/** The record's name, its facts or their boxes, and Edit; an archived client's reads only. */
function RecordBody(props: {
  readonly client: OperationsClient;
  readonly record: ClientRecordView;
  readonly team: readonly TeamMemberView[];
  readonly editing: boolean;
  readonly onEditing: (editing: boolean) => void;
  readonly onReload: () => void;
}): ReactElement {
  const { record, editing } = props;
  return (
    <section aria-label={`${record.name}'s record`}>
      <h2 className="clbook__name">{record.name}</h2>
      {record.archived ? (
        <p className="card__sub">This client is archived: its record reads and does not change.</p>
      ) : null}
      {editing && !record.archived ? (
        <EditFacts
          key={record.revision}
          client={props.client}
          record={record}
          team={props.team}
          onCancel={() => {
            // Read again, so a save someone made meanwhile shows before the next edit.
            props.onEditing(false);
            props.onReload();
          }}
          onSaved={() => {
            props.onEditing(false);
            props.onReload();
          }}
        />
      ) : (
        <>
          <Facts record={record} team={props.team} />
          {record.archived ? null : (
            <button
              className="btn btn--secondary btn--sm"
              type="button"
              onClick={() => {
                props.onEditing(true);
              }}
            >
              Edit
            </button>
          )}
        </>
      )}
    </section>
  );
}

export function ClientRecord(props: {
  readonly client: OperationsClient;
  readonly grantKey: string;
  readonly recordId: string;
  readonly onBack: () => void;
}): ReactElement {
  const { client, recordId } = props;
  const [editing, setEditing] = useState(false);
  const team = useTeam(client, props.grantKey);
  const { state, reload } = useRead<RecordGetResult>({
    grantKey: props.grantKey,
    run: async () =>
      recordOrUnavailable(await client.read<RecordGetResult>('record.get', { recordId })),
    deps: [client, recordId],
  });
  return (
    <div className="clbook" data-client-record={recordId}>
      <button className="btn btn--text btn--sm" type="button" onClick={props.onBack}>
        All clients
      </button>
      <RecordState state={state} subject="client record" onRetry={reload} keep>
        {({ record }) => (
          <RecordBody
            client={client}
            record={record}
            team={team}
            editing={editing}
            onEditing={setEditing}
            onReload={reload}
          />
        )}
      </RecordState>
    </div>
  );
}
