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
// client person's only and has no row here. `form` reads the client's website onboarding
// questionnaire instead, inside the same delegation (`questionnaire-website-read.ts`).

import { isUuid, type Delegation, type TenantQuery } from '../../../core-records/src/index.ts';
import { holdAgentClientModelUse } from '../../../core-records/src/authority/agent-model-binding.ts';
import type { CommandName } from '../../../core-wire/src/index.ts';
import type { AgentCall, AgentRequest } from './agent-call.ts';
import { serveDelegated } from './agent-last-check.ts';
import { readQuestionnaire } from '../reads/questionnaire-read.ts';
import { readWebsiteQuestionnaire } from '../reads/questionnaire-website-read.ts';
import { invalid } from './operands.ts';
import { isCommandRefusal, refuseCommand, refuseNotFound } from './refusal.ts';
import { refused, type JudgedLast, type Refused } from './outcome.ts';
import { WEBSITE_ONBOARDING, questionnaireForm } from './questionnaire-website.ts';

/** The form an agent's read names: brand voice unless it sends `website_onboarding`. */
export interface QuestionnaireAgentOperands {
  readonly website: boolean;
}

/** A questionnaire row: checked on the client its body names, and served on that client alone. */
export interface QuestionnaireAgentRow {
  readonly authority: 'record';
  readonly subjectTask: 'party';
  readonly replay: 'serveAgain';
  readonly identifiers: readonly string[];
  readonly operands: (request: AgentRequest) => QuestionnaireAgentOperands | Refused;
  readonly serve: (
    tx: TenantQuery,
    call: AgentCall,
    operands: QuestionnaireAgentOperands,
    delegation: Delegation,
    clientId: string | undefined,
  ) => Promise<JudgedLast>;
}

const QUESTIONNAIRE_GET: QuestionnaireAgentRow = {
  authority: 'record',
  subjectTask: 'party',
  replay: 'serveAgain',
  identifiers: ['clientId'],
  // Asked after the delegation, as every row's body is: a caller outside it learns nothing.
  operands: (request) => {
    if (!isUuid(request['clientId']))
      return refused(invalid('clientId', 'Send clientId as the client your delegation names.'));
    const form = questionnaireForm(request['form']);
    return typeof form === 'string' ? { website: form === WEBSITE_ONBOARDING } : refused(form);
  },
  // The client the delegation was checked on is the client read: never the body read again.
  serve: serveDelegated(async (tx, call, { website }, _delegation, clientId) => {
    if (clientId === undefined) return refused(refuseNotFound(['clientId']));
    if (!(await holdAgentClientModelUse(tx, call.session.actorId, clientId)))
      return refused(
        refuseCommand('CLIENT_MODEL_USE_OFF', [], ['Client model use is unavailable.']),
      );
    const read = website
      ? await readWebsiteQuestionnaire(tx, clientId)
      : await readQuestionnaire(tx, true, clientId);
    if (isCommandRefusal(read)) return refused(read);
    return { recordId: null, revision: null, detail: { questionnaire: read.questionnaire } };
  }, 'party'),
};

export const questionnaireAgentRows = <T>(
  close: (typed: QuestionnaireAgentRow) => T,
): readonly (readonly [Extract<CommandName, 'questionnaire.get'>, T])[] => [
  ['questionnaire.get', close(QUESTIONNAIRE_GET)],
];
