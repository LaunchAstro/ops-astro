// SPDX-License-Identifier: AGPL-3.0-only
//
// `record.update` on the agent path (#2642; roadmap#980 question 8, answered
// yes, round register 38): an agent edits a client's facts inside its
// delegation only. The row is a `record` row on the body's `recordId`, so the
// delegation check (`agent-authority.ts`) asks `record:write` at exactly that
// client record: a delegation minted for a task, or for another client, is
// DELEGATION_OUT_OF_PURPOSE, one without the `record` collection the same,
// and a delegating person who lost the grant DELEGATION_NARROWED. Past it,
// the store refuses a client with "no agent edits" on (CLIENT_NO_AGENT_EDITS)
// and an archived one, under the client's lock. The first-client gate stands
// in front, as for every client-data command (`agent-envelope.ts`).

import type { Delegation, TenantQuery } from '../../../core-records/src/index.ts';
import type { AgentCall, AgentRequest, NoOperands } from './agent-call.ts';
import { serveDelegated } from './agent-last-check.ts';
import { recordIdOperand } from './agent-operands.ts';
import { refused, type JudgedLast, type Refused } from './outcome.ts';
import { refuseNotFound } from './refusal.ts';
import { updateRecordAs } from './record-update.ts';
import { changeContactAsAgent } from './contact-agent.ts';

/** The row `agent-operations.ts` serves `record.update` by. */
export const RECORD_UPDATE: {
  readonly authority: 'record';
  readonly subjectTask: 'client';
  readonly replay: 'reauthorise';
  readonly operands: (request: AgentRequest) => NoOperands | Refused;
  readonly serve: (
    tx: TenantQuery,
    call: AgentCall,
    operands: NoOperands,
    delegation: Delegation,
    recordId: string | undefined,
  ) => Promise<JudgedLast>;
} = {
  authority: 'record',
  // #2644: checked on `clientRecordId` when the body names one (a contact's card), else `recordId`.
  subjectTask: 'client',
  replay: 'reauthorise',
  operands: recordIdOperand(() => refuseNotFound(['recordId'])),
  // The record the delegation was checked on is the record written: never the body read again.
  serve: serveDelegated(async (tx, call, _operands, _delegation, recordId) => {
    const { session, request } = call;
    if (recordId === undefined) return refused(refuseNotFound(['recordId']));
    if (request['clientRecordId'] !== undefined) {
      return await changeContactAsAgent(tx, call, recordId);
    }
    const asked = {
      operationId: String(request.operationId),
      recordId,
      expectedRevision: request['expectedRevision'],
      fields: request['fields'],
    };
    return await updateRecordAs(tx, session.actorId, asked, true);
  }),
};
