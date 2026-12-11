// SPDX-License-Identifier: AGPL-3.0-only
//
// The contact commands on the agent path (#2644; roadmap#980 question 8,
// answered yes): an agent keeps a client's contacts only inside a delegation
// minted for that client's record. Each row is a `record` row checked on the
// client record (`clientRecordId` for a person made, `recordId` for a link),
// so a delegation minted for a task or for another client is
// DELEGATION_OUT_OF_PURPOSE. Past it the person named must be that client's
// contact (`contact-door.ts`), then the store refuses a client with "no agent
// edits" on and an archived one under the client's lock. An agent never makes
// a client: `record.create` here makes a person or nothing. The first-client
// gate stands in front, as for every client-data command (`agent-envelope.ts`).
// `record.create` of a client tag adds the business's tag of that name
// to the client checked, made first when there is none, and the link
// commands add and remove a client tag: tags are agent-delegated as contacts
// and services are.

import type { Delegation, TenantQuery } from '../../../core-records/src/index.ts';
import { CLIENT_TAG_TYPE_KEY, PERSON_TYPE_KEY } from '../../../core-records/src/index.ts';
import { serveDelegated } from './agent-last-check.ts';
import type { AgentCall, AgentRequest, NoOperands } from './agent-call.ts';
import { recordIdOperand } from './agent-operands.ts';
import {
  changeContact,
  createContact,
  makeMainContact,
  type ContactCaller,
} from './contact-handlers.ts';
import { linkEither, unlinkEither } from './service-handlers.ts';
import { createClientTag } from './client-tag-handlers.ts';
import { refuseNotThisClientsContact } from './contact-door.ts';
import { refused, type HandlerOutcome, type JudgedLast, type Refused } from './outcome.ts';
import { refuseCommand, refuseNotFound } from './refusal.ts';

/** A contact row: a `record` row on the client record the check was made on. */
export interface ContactAgentRow {
  readonly authority: 'record';
  readonly subjectTask: 'client' | 'record';
  readonly replay: 'reauthorise';
  readonly operands: (request: AgentRequest) => NoOperands | Refused;
  readonly serve: (
    tx: TenantQuery,
    call: AgentCall,
    operands: NoOperands,
    delegation: Delegation,
    clientId: string | undefined,
  ) => Promise<JudgedLast>;
}

/** The agent writing, under its delegation. */
const agentCaller = (call: AgentCall): ContactCaller => ({
  actorId: call.session.actorId,
  byAgent: true,
});

/** An agent makes a person, with the client they are a contact of, or a client's tag; never a client. */
const NOT_A_PERSON = refuseCommand(
  'FIELD_VALUE_INVALID',
  ['type'],
  [
    'An agent makes a person, with the clientRecordId of the client they are a contact of, or a client_tag with the clientRecordId of the client it tags.',
  ],
);

const RECORD_CREATE: ContactAgentRow = {
  authority: 'record',
  subjectTask: 'client',
  replay: 'reauthorise',
  // Asked after the delegation, as every row's body is: a caller outside it learns nothing of it.
  operands: () => ({}),
  // The client the delegation was checked on is the client written: never the body read again.
  serve: serveDelegated(async (tx, call, _operands, _delegation, clientId) => {
    const { request } = call;
    const type = request['type'];
    if (
      (type !== PERSON_TYPE_KEY && type !== CLIENT_TAG_TYPE_KEY) ||
      typeof request['clientRecordId'] !== 'string'
    ) {
      return refused(NOT_A_PERSON);
    }
    if (clientId === undefined) return refused(refuseNotFound(['clientRecordId']));
    if (type === CLIENT_TAG_TYPE_KEY) {
      return await createClientTag(tx, agentCaller(call), {
        clientRecordId: clientId,
        fields: request['fields'],
      });
    }
    return await createContact(tx, agentCaller(call), {
      clientRecordId: clientId,
      fields: call.request['fields'],
      main: call.request['main'],
    });
  }),
};

type LinkWrite = typeof linkEither | typeof unlinkEither | typeof makeMainContact;

/** A link command on the client record checked, once the person is its contact or the service (#2646) or tag its business's. */
const linkRow = (write: LinkWrite): ContactAgentRow => ({
  authority: 'record',
  subjectTask: 'record',
  replay: 'reauthorise',
  operands: recordIdOperand(() => refuseNotFound(['recordId'])),
  serve: serveDelegated(async (tx, call, _operands, _delegation, clientId) => {
    if (clientId === undefined) return refused(refuseNotFound(['recordId']));
    const body = { ...call.request, recordId: clientId };
    const notContact = await refuseNotThisClientsContact(tx, call.request.command, body);
    if (notContact !== undefined) return refused(notContact);
    return await write(tx, agentCaller(call), {
      recordId: clientId,
      contactRecordId: call.request['contactRecordId'],
      serviceRecordId: call.request['serviceRecordId'],
      tagRecordId: call.request['tagRecordId'],
      role: call.request['role'],
    });
  }),
});

/** A contact's card changed by an agent, through the client record checked. */
export async function changeContactAsAgent(
  tx: TenantQuery,
  call: AgentCall,
  clientId: string,
): Promise<HandlerOutcome> {
  const body = { ...call.request, clientRecordId: clientId };
  const notContact = await refuseNotThisClientsContact(tx, 'record.update', body);
  if (notContact !== undefined) return refused(notContact);
  return await changeContact(tx, agentCaller(call), {
    operationId: String(call.request.operationId),
    clientRecordId: clientId,
    recordId: call.request['recordId'],
    expectedRevision: call.request['expectedRevision'],
    fields: call.request['fields'],
  });
}

type ContactAgentName =
  'record.create' | 'record.link' | 'record.unlink' | 'record.set_main_contact';

export const contactAgentRows = <T>(
  close: (typed: ContactAgentRow) => T,
): readonly (readonly [ContactAgentName, T])[] => [
  ['record.create', close(RECORD_CREATE)],
  ['record.link', close(linkRow(linkEither))],
  ['record.unlink', close(linkRow(unlinkEither))],
  ['record.set_main_contact', close(linkRow(makeMainContact))],
];
