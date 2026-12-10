// SPDX-License-Identifier: AGPL-3.0-only
//
// ONE CLIENT'S CARD, walked into from the Clients panel (#2642, #2933; DOCK.md
// section 3, CS-7.7). It reads `record.get` and draws the card in the
// mockup's shape (`client-card.tsx`): the identity row, the website chip, the
// route cards, Next up and four facts, then More details holding every other
// field the client type has, in its layout's order, so a field the business
// adds shows with no code change (RC-1, RC-21).
//
// **The pencil** turns every fact into its box where it stands
// (`edit-facts.tsx`); Save sends the changed lines as one version. A refusal
// is quoted in the server's words, which name the field. Someone else's save
// meanwhile is refused as stale and nothing is written; Cancel reads the
// record again and shows theirs.
//
// Its contacts sit below the facts (#2654, `contacts/ClientContacts.tsx`), as
// `record.get` lists them, then the activity kinds, drawn and not pressable
// until the activity log comes (R56), and its services (#2703,
// `services/ClientServices.tsx`), with the business's services from
// `service.list` to pick from. Their writes go through this view's operations
// client, and an applied one reads the record (and the services) again.
// Below them, the client's brand voice, read only (`brand-voice-section.tsx`),
// on its own read: absent for a reader not granted it. Between the contacts and
// the services, the client's one login (`client-login.tsx`), on its own read
// and drawn only for a teammate who may share the client.
//
// An archived client's card reads and offers no pencil. The panel is keyed on
// the grant (`Clients.tsx`), so after a business or person switch nothing of
// this client stays on screen.

import { useState, type ReactElement } from 'react';
import { Icon } from '@launchastro/ui';
import type {
  ClientRecordView,
  RecordContactView,
  RecordGetResult,
  RecordServiceView,
  TeamListResult,
  TeamMemberView,
} from '../../../../../packages/core-wire/src/index.ts';
import { useRead } from '../../data/use-read.ts';
import type { CallResult, OperationsClient } from '../../operations/client.ts';
import { RecordState } from '../../views/record-state.tsx';
import { useFactEdit } from './edit-facts.tsx';
import { CardHead } from './client-card.tsx';
import { ActivityKinds, MoreDetails } from './card-details.tsx';
import { useClientWork, useIndustries, useShowsBilling, type ClientWork } from './card-reads.ts';
import { ClientContacts } from '../contacts/ClientContacts.tsx';
import {
  ClientServices,
  useServiceWrites,
  type ServiceWrites,
} from '../services/ClientServices.tsx';
import { useServiceCatalogue, type ServiceCatalogue } from '../services/service-catalogue.ts';
import { BrandVoiceSection } from './brand-voice-section.tsx';
import { useLoginIds, type LoginIds } from './client-login-acts.ts';
import { ClientLogin } from './client-login.tsx';

/** An answer with no record, or no contacts or services list, in it is not drawn as one. */
function recordOrUnavailable(answer: CallResult<RecordGetResult>): CallResult<RecordGetResult> {
  if (!('ok' in answer)) return answer;
  const { record, contacts, services } = answer.value as Partial<RecordGetResult>;
  if (Array.isArray(record?.fields) && Array.isArray(contacts) && Array.isArray(services)) {
    return answer;
  }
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

interface BodyProps {
  readonly client: OperationsClient;
  readonly grantKey: string;
  readonly record: ClientRecordView;
  readonly contacts: readonly RecordContactView[];
  readonly services: readonly RecordServiceView[];
  readonly catalogue: ServiceCatalogue | null;
  readonly serviceWrites: ServiceWrites;
  readonly loginIds: LoginIds;
  readonly team: readonly TeamMemberView[];
  readonly work: ClientWork;
  readonly industries: readonly string[];
  readonly showsBilling: boolean;
  readonly editing: boolean;
  readonly onEditing: (editing: boolean) => void;
  readonly moreOpen: boolean;
  readonly onMoreOpen: (open: boolean) => void;
  readonly onReload: () => void;
}

/** The card's facts, read or, while the pencil is on, each its box in place. */
function Facts(props: BodyProps): ReactElement {
  const { record } = props;
  const editing = props.editing && !record.archived;
  const edit = useFactEdit(props.client, record, () => {
    props.onEditing(false);
    props.onReload();
  });
  const shown = editing ? edit : null;
  const head = (
    <>
      <CardHead
        record={record}
        services={props.services}
        team={props.team}
        work={props.work}
        industries={props.industries}
        edit={shown}
        onEdit={() => {
          props.onEditing(true);
        }}
        onCancel={() => {
          // Read again, so a save someone made meanwhile shows before the next edit.
          props.onEditing(false);
          props.onReload();
        }}
      />
      <MoreDetails
        record={record}
        team={props.team}
        edit={shown}
        showsBilling={props.showsBilling}
        open={props.moreOpen}
        onOpen={props.onMoreOpen}
      />
    </>
  );
  if (!editing) {
    return (
      <div className="clcard" data-client-facts>
        {head}
      </div>
    );
  }
  return (
    <form
      className="clcard"
      data-client-facts
      data-client-edit
      onSubmit={(event) => {
        event.preventDefault();
        edit.save();
      }}
    >
      {head}
    </form>
  );
}

/** The card, its contacts, the activity kinds, login, services and brand voice. */
function RecordBody(props: BodyProps): ReactElement {
  const { record, client } = props;
  return (
    <section aria-label={`${record.name}'s record`}>
      {record.archived ? (
        <p className="card__sub">This client is archived: its record reads and does not change.</p>
      ) : null}
      {/* A new revision starts the boxes afresh from what was saved. */}
      <Facts key={`${String(record.revision)} ${String(props.editing)}`} {...props} />
      <ClientContacts
        clientId={record.recordId}
        contacts={props.contacts}
        archived={record.archived}
        send={async (name, body, options) => await client.mutate(name, body, options)}
        newOperationId={() => client.newOperationId()}
        onChanged={props.onReload}
      />
      <ActivityKinds />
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
  const [moreOpen, setMoreOpen] = useState(false);
  // Each write the card makes reads the client's open work again.
  const [changes, setChanges] = useState(0);
  const team = useTeam(client, props.grantKey);
  const work = useClientWork(client, props.grantKey, recordId, changes);
  const industries = useIndustries(client, props.grantKey);
  const showsBilling = useShowsBilling(client, props.grantKey);
  const services = useServiceCatalogue(client, props.grantKey);
  const { serviceWrites, loginIds } = useHeldWrites(client);
  const { state, reload } = useRead<RecordGetResult>({
    grantKey: props.grantKey,
    run: async () =>
      recordOrUnavailable(await client.read<RecordGetResult>('record.get', { recordId })),
    deps: [client, recordId],
  });
  // The name the card draws, kept beside the back chevron while the record is read again.
  const shownName =
    state.outcome === 'ready' || state.outcome === 'empty'
      ? state.value.record.name
      : state.outcome === 'loading'
        ? (state.previous?.record.name ?? null)
        : null;
  return (
    <div className="clbook" data-client-record={recordId}>
      <div className="clcard__back">
        <button
          className="clcard__backbtn"
          type="button"
          aria-label="All clients"
          title="All clients"
          onClick={props.onBack}
        >
          <Icon name="angle-small-left" size="sm" />
        </button>
        {shownName === null ? null : <span className="clcard__backt">{shownName}</span>}
      </div>
      <RecordState state={state} subject="client record" onRetry={reload} keep>
        {({ record, contacts, services: taken }) => (
          <RecordBody
            client={client}
            grantKey={props.grantKey}
            record={record}
            contacts={contacts}
            services={taken}
            catalogue={services.catalogue}
            serviceWrites={serviceWrites}
            loginIds={loginIds}
            team={team}
            work={work}
            industries={industries}
            showsBilling={showsBilling}
            editing={editing}
            onEditing={setEditing}
            moreOpen={moreOpen}
            onMoreOpen={setMoreOpen}
            onReload={() => {
              reload();
              services.reload();
              setChanges((count) => count + 1);
            }}
          />
        )}
      </RecordState>
    </div>
  );
}
