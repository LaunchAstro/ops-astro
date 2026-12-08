// SPDX-License-Identifier: AGPL-3.0-only
//
// The brand voice questionnaire on the agent path (#2715, spec #2712): `questionnaire.get` in the
// agent operation table, spread into `AGENT_OPERATIONS` with that table's own closure, kept apart
// for its line cap. An agent reads a client's answers only inside a delegation minted for that
// client's record that carries `questionnaire:read`, asked of the client its body names in
// `clientId` (`subjectTask: 'party'`, `agent-authority.ts`) and drawn from its delegating
// person's live grant at that client's party scope, where the key is held. A delegation minted for a task or for another client is
// DELEGATION_OUT_OF_PURPOSE. A standing agent credential names no client, so it never reaches
// this read (`credential-envelope.ts`). An agent never answers: `questionnaire.answer` is a
// client person's only and has no row here.

import { isUuid, type Delegation, type TenantQuery } from '../../../core-records/src/index.ts';
import type { CommandName } from '../../../core-wire/src/index.ts';
import type { AgentCall, AgentRequest, NoOperands } from './agent-call.ts';
import { readQuestionnaire } from '../reads/questionnaire-read.ts';
import { invalid } from './operands.ts';
import { isCommandRefusal, refuseNotFound } from './refusal.ts';
import { refused, type HandlerOutcome, type Refused } from './outcome.ts';

/** A questionnaire row: checked on the client its body names, and served on that client alone. */
export interface QuestionnaireAgentRow {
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
  ) => Promise<HandlerOutcome>;
}

const QUESTIONNAIRE_GET: QuestionnaireAgentRow = {
  authority: 'record',
  subjectTask: 'party',
  replay: 'serveAgain',
  identifiers: ['clientId'],
  // Asked after the delegation, as every row's body is: a caller outside it learns nothing.
  operands: (request) =>
    isUuid(request['clientId'])
      ? {}
      : refused(invalid('clientId', 'Send clientId as the client your delegation names.')),
  // The client the delegation was checked on is the client read: never the body read again.
  serve: async (tx, _call, _operands, _delegation, clientId) => {
    if (clientId === undefined) return refused(refuseNotFound(['clientId']));
    const read = await readQuestionnaire(tx, true, clientId);
    if (isCommandRefusal(read)) return refused(read);
    return { recordId: null, revision: null, detail: { questionnaire: read.questionnaire } };
  },
};

export const questionnaireAgentRows = <T>(
  close: (typed: QuestionnaireAgentRow) => T,
): readonly (readonly [Extract<CommandName, 'questionnaire.get'>, T])[] => [
  ['questionnaire.get', close(QUESTIONNAIRE_GET)],
];
