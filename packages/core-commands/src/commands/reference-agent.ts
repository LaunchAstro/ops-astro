// SPDX-License-Identifier: AGPL-3.0-only
import {
  delegatingSubjects,
  holdClientModelUse,
  isUuid,
  listReferences,
  type Delegation,
  type TenantQuery,
} from '../../../core-records/src/index.ts';
import type { CommandName } from '../../../core-wire/src/index.ts';
import type { AgentCall, AgentRequest, NoOperands } from './agent-call.ts';
import { endedRefusal, standsAfterWaits } from './live-correction-standing.ts';
import { invalid } from './operands.ts';
import { serveDelegated } from './agent-last-check.ts';
import { applied, refused, type JudgedLast, type Refused } from './outcome.ts';
import { refuseCommand, refuseNotFound } from './refusal.ts';
import { referenceAgentProvider } from './reference-runtime.ts';

interface ReferenceAgentRow {
  readonly authority: 'record';
  readonly subjectTask: 'party';
  readonly replay: 'serveAgain';
  readonly identifiers: readonly string[];
  readonly operands: (request: AgentRequest) => NoOperands | Refused;
  readonly serve: (
    tx: TenantQuery,
    call: AgentCall,
    operands: NoOperands,
    delegation: Delegation,
    clientId: string | undefined,
  ) => Promise<JudgedLast>;
}

const MODEL_OFF = refuseCommand(
  'CLIENT_MODEL_USE_OFF',
  [],
  ['The client must allow this provider before an agent reads references.'],
);
const REFERENCE_LIST: ReferenceAgentRow = {
  authority: 'record',
  subjectTask: 'party',
  replay: 'serveAgain',
  identifiers: ['clientId'],
  operands: (request) =>
    isUuid(request['clientId'])
      ? {}
      : refused(invalid('clientId', 'Send the client your delegation names.')),
  // Judged again on the delegation and its party grant after every wait, as `questionnaire.get` is.
  serve: serveDelegated(async (tx, _call, _operands, delegation, clientId) => {
    if (clientId === undefined) return refused(refuseNotFound([]));
    const provider = referenceAgentProvider();
    if (provider === undefined) return refused(MODEL_OFF);
    if (!(await holdClientModelUse(tx, clientId, provider)).ok) return refused(MODEL_OFF);
    const stood = await standsAfterWaits(tx, {
      partyId: clientId,
      delegationId: delegation.id,
      covering: {
        subjects: await delegatingSubjects(tx, delegation),
        collection: 'questionnaire',
        action: 'read',
      },
    });
    if (stood !== 'stands') return refused(endedRefusal(stood, true));
    const references = await listReferences(tx, clientId, {
      personId: delegation.delegatePersonId,
      ownOnly: false,
      allClients: false,
      clients: [clientId],
    });
    return applied(null, null, {
      clientId,
      references: references.filter((reference) => reference.status === 'ready'),
    });
  }, 'party'),
};

export const referenceAgentRows = <T>(
  close: (typed: ReferenceAgentRow) => T,
): readonly (readonly [Extract<CommandName, 'reference.list'>, T])[] => [
  ['reference.list', close(REFERENCE_LIST)],
];
