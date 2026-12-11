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
// Its contacts sit below the facts (#2654, `contacts/ClientContacts.tsx`), as
// `record.get` lists them, and its services below them (#2703,
// `services/ClientServices.tsx`), with the business's services from
// `service.list` to pick from. Their writes go through this view's operations
// client, and an applied one reads the record (and the services) again.
// Below them, the client's brand voice, read only (`brand-voice-section.tsx`),
// on its own read: absent for a reader not granted it. Between the contacts and
// the services, the client's one login (`client-login.tsx`), on its own read
// and drawn only for a teammate who may share the client. Below the services,
// its tags (`tags/ClientTags.tsx`), one type-ahead box over the
// business's client tags.
//
// An archived client's record reads and offers no Edit. The panel is keyed on
// the grant (`Clients.tsx`), so after a business or person switch nothing of
// this client stays on screen.

import { useState, type ReactElement } from 'react';
import type {
  ClientRecordView,
  RecordContactView,
  RecordGetResult,
  RecordServiceView,
  TeamListResult,
  TeamMemberView,
} from '../../../../../packages/core-wire/src/index.ts';
import { useLiveRefresh } from '../../data/live-refresh.ts';
import { useRead } from '../../data/use-read.ts';
import type { CallResult, OperationsClient } from '../../operations/client.ts';
import { RecordState } from '../../views/record-state.tsx';
import { HistoryOf, ValueOf } from './record-values.tsx';
import { EditFacts } from './edit-facts.tsx';
import { ClientContacts } from '../contacts/ClientContacts.tsx';
import {
  ClientServices,
  useServiceWrites,
  type ServiceWrites,
} from '../services/ClientServices.tsx';
import { useServiceCatalogue, type ServiceCatalogue } from '../services/service-catalogue.ts';
import { ClientTags } from '../tags/ClientTags.tsx';
import { BrandVoiceSection } from './brand-voice-section.tsx';
import { useLoginIds, type LoginIds } from './client-login-acts.ts';
import { ClientLogin } from './client-login.tsx';

/** An answer with no record, or no contacts or services list, in it is not drawn as one. */
function recordOrUnavailable(answer: CallResult<RecordGetResult>): CallResult<RecordGetResult> {
  if (!('ok' in answer)) return answer;
  const { record, contacts, services, tags } = answer.value as Partial<RecordGetResult>;
  if (Array.isArray(record?.fields) && Array.isArray(contacts) && Array.isArray(services)) {
    // An answer from before client tags carries none: drawn as no tags.
    return Array.isArray(tags) ? answer : { ok: true, value: { ...answer.value, tags: [] } };
  }
  return {
    unavailable: true,
    because: 'The API answered with something this screen could not read.',
  };
}

/** The team, for the owner field; a reader refused the list sees ids as "a former team member". */
function useTeam(client: OperationsClient, grantKey: string): readonly TeamMemberView[] {
  const { state, refresh } = useRead<TeamListResult>({
    grantKey,
    run: async () => await client.read<TeamListResult>('team.list', {}),
    deps: [client],
  });
  useLiveRefresh(client, grantKey, 'people', refresh);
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

interface BodyProps {
  readonly client: OperationsClient;
  readonly grantKey: string;
  readonly record: ClientRecordView;
  readonly contacts: readonly RecordContactView[];
  readonly services: readonly RecordServiceView[];
  readonly tags: RecordGetResult['tags'];
  readonly catalogue: ServiceCatalogue | null;
  readonly serviceWrites: ServiceWrites;
  readonly loginIds: LoginIds;
  readonly team: readonly TeamMemberView[];
  readonly editing: boolean;
  readonly onEditing: (editing: boolean) => void;
  readonly onReload: () => void;
}

/** The facts or their boxes, and Edit; an archived client's facts read only. */
function FactsOrEdit(props: BodyProps): ReactElement {
  const { record } = props;
  if (props.editing && !record.archived) {
    return (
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
    );
  }
  return (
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
  );
}

/** The record's name, facts, contacts, services, tags and brand voice; an archived client's read only. */
function RecordBody(props: BodyProps): ReactElement {
  const { record, client } = props;
  return (
    <section aria-label={`${record.name}'s record`}>
      <h2 className="clbook__name">{record.name}</h2>
      {record.archived ? (
        <p className="card__sub">This client is archived: its record reads and does not change.</p>
      ) : null}
      <FactsOrEdit {...props} />
      <ClientContacts
        clientId={record.recordId}
        contacts={props.contacts}
        archived={record.archived}
        send={async (name, body, options) => await client.mutate(name, body, options)}
        newOperationId={() => client.newOperationId()}
        onChanged={props.onReload}
      />
      <ClientLogin
        client={client}
        grantKey={props.grantKey}
        clientId={record.recordId}
        contacts={props.contacts}
        archived={record.archived}
        ids={props.loginIds}
      />
      <ClientServices
        clientId={record.recordId}
        services={props.services}
        catalogue={props.catalogue}
        archived={record.archived}
        writes={props.serviceWrites}
        onChanged={props.onReload}
      />
      <ClientTags
        client={client}
        clientId={record.recordId}
        tags={props.tags}
        archived={record.archived}
        onChanged={props.onReload}
      />
      <BrandVoiceSection client={client} grantKey={props.grantKey} clientId={record.recordId} />
    </section>
  );
}

/** The service writes and login ids held above the record's read, so a failed read again keeps them. */
function useHeldWrites(client: OperationsClient) {
  const serviceWrites = useServiceWrites(
    async (name, body, options) => await client.mutate(name, body, options),
    () => client.newOperationId(),
  );
  return { serviceWrites, loginIds: useLoginIds() };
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
  const services = useServiceCatalogue(client, props.grantKey);
  const { serviceWrites, loginIds } = useHeldWrites(client);
  const { state, reload, refresh } = useRead<RecordGetResult>({
    grantKey: props.grantKey,
    run: async () =>
      recordOrUnavailable(await client.read<RecordGetResult>('record.get', { recordId })),
    deps: [client, recordId],
  });
  useLiveRefresh(client, props.grantKey, `client:${recordId}`, refresh);
  return (
    <div className="clbook" data-client-record={recordId}>
      <button className="btn btn--text btn--sm" type="button" onClick={props.onBack}>
        All clients
      </button>
      <RecordState state={state} subject="client record" onRetry={reload} keep>
        {({ record, contacts, services: taken, tags }) => (
          <RecordBody
            client={client}
            grantKey={props.grantKey}
            record={record}
            contacts={contacts}
            services={taken}
            tags={tags}
            catalogue={services.catalogue}
            serviceWrites={serviceWrites}
            loginIds={loginIds}
            team={team}
            editing={editing}
            onEditing={setEditing}
            onReload={() => {
              reload();
              services.reload();
            }}
          />
        )}
      </RecordState>
    </div>
  );
}
