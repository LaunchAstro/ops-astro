// SPDX-License-Identifier: AGPL-3.0-only
//
// ONE CLIENT'S CARD, walked into from the Clients panel (DOCK.md section 3,
// CS-7.7). It reads `record.get` and draws the card in the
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
// The tags are one of the facts up front (`tags/ClientTags.tsx`), read as
// chips until the pencil is on, then one type-ahead box over the business's
// client tags whose choices apply at once. Below the facts, the activity kinds,
// drawn and not pressable until the activity log comes (R56), then the
// contacts as the mockup's chip row ending in Add contact
// (`contacts/ClientContacts.tsx`). The client's one login (`client-login.tsx`)
// is given, resent and ended from the card of the contact it is for, and only
// for a teammate who may share the client. Package and the services are not
// drawn or changed here (the owner moved them to tags); what is stored stays.
// Their writes go through this view's operations client, and an applied one
// reads the record again. Below them, the client's brand voice, read only
// (`brand-voice-section.tsx`), on its own read: absent for a reader not
// granted it, with the AI permission folded into one line above it. Last, the
// client's website answers (`website-section.tsx`), read only, on their own read.
//
// An archived client's card reads and offers no pencil. The panel is keyed on
// the grant (`Clients.tsx`), so after a business or person switch nothing of
// this client stays on screen.

import { useState, type ReactElement, type ReactNode } from 'react';
import type {
  ClientRecordView,
  RecordContactView,
  RecordGetResult,
  TeamMemberView,
} from '../../../../../packages/core-wire/src/index.ts';
import type { ReadState } from '../../data/authorised-read.ts';
import { useRead } from '../../data/use-read.ts';
import { useLiveRefresh } from '../../data/live-refresh.ts';
import type { CallResult, OperationsClient } from '../../operations/client.ts';
import { RecordState } from '../../views/record-state.tsx';
import { useFactEdit, useFactHold, type FactHold } from './edit-facts.tsx';
import { BackRow, CardHead } from './client-card.tsx';
import { ActivityKinds, MoreDetails } from './card-details.tsx';
import { useCardReads, type ClientWork } from './card-reads.ts';
import { ClientContacts } from '../contacts/ClientContacts.tsx';
import { ClientTags } from '../tags/ClientTags.tsx';
import { BrandVoiceSection } from './brand-voice-section.tsx';
import { useLoginIds, type LoginIds } from './client-login-acts.ts';
import { ClientEnquiries } from './client-enquiries.tsx';
import { ContactLogin, useClientLogin } from './client-login.tsx';
import { WebsiteSection } from './website-section.tsx';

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

interface BodyProps {
  readonly client: OperationsClient;
  readonly grantKey: string;
  readonly record: ClientRecordView;
  readonly contacts: readonly RecordContactView[];
  readonly tags: RecordGetResult['tags'];
  readonly loginIds: LoginIds;
  readonly factHold: FactHold;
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

/** The card read, or while the pencil is on a form whose submit saves the boxes. */
function FactsFrame(props: {
  readonly editing: boolean;
  readonly onSave: () => void;
  readonly children: ReactNode;
}): ReactElement {
  if (!props.editing) {
    return (
      <div className="clcard" data-client-facts>
        {props.children}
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
        props.onSave();
      }}
    >
      {props.children}
    </form>
  );
}

/** The card's facts, read or, while the pencil is on, each its box in place. */
function Facts(props: BodyProps & { readonly tagsFact: ReactNode }): ReactElement {
  const { record } = props;
  const editing = props.editing && !record.archived;
  const edit = useFactEdit(
    props.client,
    record,
    () => {
      props.onEditing(false);
      props.onReload();
    },
    editing ? props.factHold : undefined,
  );
  const shown = editing ? edit : null;
  return (
    <FactsFrame editing={editing} onSave={edit.save}>
      <CardHead
        record={record}
        tags={props.tagsFact}
        team={props.team}
        work={props.work}
        industries={props.industries}
        edit={shown}
        onEdit={() => {
          props.onEditing(true);
        }}
        onCancel={() => {
          // Read again, so a save someone made meanwhile shows before the next edit.
          props.factHold.current = null;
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
    </FactsFrame>
  );
}

/** The contacts, each card carrying the client login's line for its contact. */
function Contacts(props: BodyProps): ReactElement {
  const { record, client } = props;
  const read = useClientLogin({
    client,
    grantKey: props.grantKey,
    clientId: record.recordId,
    archived: record.archived,
    ids: props.loginIds,
  });
  const login = read?.login ?? null;
  const listed = props.contacts.some((contact) => contact.personId === login?.personId);
  return (
    <ClientContacts
      clientId={record.recordId}
      contacts={props.contacts}
      archived={record.archived}
      send={async (name, body, options) => await client.mutate(name, body, options)}
      newOperationId={() => client.newOperationId()}
      onChanged={props.onReload}
      {...(read === null
        ? {}
        : {
            loginFor: (card) => (
              <ContactLogin read={read} personId={card.personId} hasEmail={card.email !== null} />
            ),
            loginHolder:
              login === null || login.state === 'none' || login.personId === null || listed
                ? null
                : {
                    name: login.name ?? 'Client login',
                    body: <ContactLogin read={read} personId={login.personId} hasEmail />,
                  },
          })}
    />
  );
}

/** The card with its tags, the activity kinds, the contacts, brand voice and website answers. */
function RecordBody(props: BodyProps): ReactElement {
  const { record, client } = props;
  const editing = props.editing && !record.archived;
  return (
    <section aria-label={`${record.name}'s record`}>
      {record.archived ? (
        <p className="card__sub">This client is archived: its record reads and does not change.</p>
      ) : null}
      {/* Keep a mounted edit through remote revisions; a new edit starts with fresh facts. */}
      <Facts
        key={`${record.recordId} ${String(editing)}`}
        {...props}
        tagsFact={
          <ClientTags
            client={client}
            clientId={record.recordId}
            tags={props.tags}
            archived={record.archived}
            readOnly={!editing}
            onChanged={props.onReload}
          />
        }
      />
      <ActivityKinds />
      <Contacts {...props} />
      <ClientEnquiries client={client} grantKey={props.grantKey} clientId={record.recordId} />
      <BrandVoiceSection client={client} grantKey={props.grantKey} clientId={record.recordId} />
      <WebsiteSection client={client} grantKey={props.grantKey} clientId={record.recordId} />
    </section>
  );
}

/** The name the card draws, kept beside the back chevron while the record is read again. */
function nameOf(state: ReadState<RecordGetResult>): string | null {
  if (state.outcome === 'ready' || state.outcome === 'empty') return state.value.record.name;
  if (state.outcome === 'loading') return state.previous?.record.name ?? null;
  return null;
}

interface ClientRecordProps {
  readonly client: OperationsClient;
  readonly grantKey: string;
  readonly recordId: string;
  readonly onBack: () => void;
}

export function ClientRecord(props: ClientRecordProps): ReactElement {
  const { client, recordId } = props;
  const [editing, setEditing] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  // Each write the card makes reads the client's open work again.
  const [changes, setChanges] = useState(0);
  const reads = useCardReads(client, props.grantKey, recordId, changes);
  // The login writes' ids are held above the record's read, so a failed read again keeps them.
  const loginIds = useLoginIds();
  const factHold = useFactHold();
  const { state, reload, refresh } = useRead<RecordGetResult>({
    grantKey: props.grantKey,
    run: async () =>
      recordOrUnavailable(await client.read<RecordGetResult>('record.get', { recordId })),
    deps: [client, recordId],
  });
  useLiveRefresh(client, props.grantKey, `client:${recordId}`, refresh);
  return (
    <div className="clbook" data-client-record={recordId}>
      <BackRow name={nameOf(state)} onBack={props.onBack} />
      <RecordState state={state} subject="client record" onRetry={reload} keep>
        {({ record, contacts, tags }) => (
          <RecordBody
            {...reads}
            loginIds={loginIds}
            factHold={factHold}
            client={client}
            grantKey={props.grantKey}
            record={record}
            contacts={contacts}
            tags={tags}
            editing={editing}
            onEditing={setEditing}
            moreOpen={moreOpen}
            onMoreOpen={setMoreOpen}
            onReload={() => {
              reload();
              setChanges((count) => count + 1);
            }}
          />
        )}
      </RecordState>
    </div>
  );
}
