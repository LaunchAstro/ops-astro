// SPDX-License-Identifier: AGPL-3.0-only
//
// `questionnaire.answer` (#2715, spec #2712): one brand voice answer saved on the client's
// record, the tracked action `questionnaire answer saved (question)`. `questionnaire:write` is
// asked of that client (party scope) by the envelope (`client-lookups.ts`); an agent never
// reaches it. The store locks the client, refuses an archived one, checks the answer against
// the current definition, makes the brand voice record and its link on the first answer and
// keeps each changed answer's old and new value (`core-records/src/voice/answers-store.ts`).
// A resend of one `operationId` is the envelope's replay; a second value for one question
// replaces the first. The applied detail names the client, the record and the question, never
// a value; the answers are read back by `questionnaire.get`. A request naming the
// `website_onboarding` form saves a website answer instead (`questionnaire-website.ts`).

import { isUuid, saveVoiceAnswer, type TenantQuery } from '../../../core-records/src/index.ts';
import type { CommandContext } from './context.ts';
import { applied, refused, type HandlerOutcome } from './outcome.ts';
import { invalid } from './operands.ts';
import { refuseNotFound } from './refusal.ts';
import type { RequestOf } from './handler-types.ts';
import { WEBSITE_ONBOARDING, answerWebsite, questionnaireForm } from './questionnaire-website.ts';

const CLIENT_FIX = 'Send clientId as a client’s id from client.list.';

export async function answerQuestionnaire(
  tx: TenantQuery,
  context: CommandContext,
  request: RequestOf<'questionnaire.answer'>,
): Promise<HandlerOutcome> {
  const { clientId } = request;
  if (typeof clientId !== 'string') return refused(invalid('clientId', CLIENT_FIX));
  if (!isUuid(clientId)) return refused(refuseNotFound(['clientId']));
  const target = clientId.toLowerCase();
  const form = questionnaireForm(request.form);
  if (typeof form !== 'string') return refused(form);
  if (form === WEBSITE_ONBOARDING) return await answerWebsite(tx, context, target, request);
  const saved = await saveVoiceAnswer(tx, {
    clientId: target,
    version: request.version,
    questionCode: request.questionCode,
    value: request.value,
    actorId: context.session.actorId,
    operationId: request.operationId,
  });
  if (!saved.ok) return refused(saved.refusal);
  return applied(saved.recordId, saved.revision, {
    clientId: target,
    recordId: saved.recordId,
    questionCode: saved.questionCode,
    changed: saved.changed,
  });
}
