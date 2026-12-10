// SPDX-License-Identifier: AGPL-3.0-only
//
// `questionnaire.submit` (#2716, spec #2712): a client's brand voice answers submitted, the
// tracked action `form submitted (brand voice, version)`, audited (CS-11.25).
// `questionnaire:write` is asked of that client (party scope) by the envelope
// (`client-lookups.ts`); an agent never reaches it. The store locks the client, refuses an
// archived one and one short of 80 percent answered, and writes one append-only submission
// holding a snapshot of the answers (`core-records/src/voice/submissions-store.ts`). A resend
// of one `operationId` is the envelope's replay; a second submit adds a second submission. The
// applied detail names the client, the submission and the version, never an answer. A request
// naming the `website_onboarding` form submits the website answers (`questionnaire-website.ts`).

import {
  isUuid,
  submitVoiceQuestionnaire,
  type TenantQuery,
} from '../../../core-records/src/index.ts';
import type { CommandContext } from './context.ts';
import { applied, refused, type HandlerOutcome } from './outcome.ts';
import { invalid } from './operands.ts';
import { refuseNotFound } from './refusal.ts';
import type { RequestOf } from './handler-types.ts';
import { WEBSITE_ONBOARDING, questionnaireForm, submitWebsite } from './questionnaire-website.ts';

const CLIENT_FIX = 'Send clientId as a client’s id from client.list.';

export async function submitQuestionnaire(
  tx: TenantQuery,
  context: CommandContext,
  request: RequestOf<'questionnaire.submit'>,
): Promise<HandlerOutcome> {
  const { clientId } = request;
  if (typeof clientId !== 'string') return refused(invalid('clientId', CLIENT_FIX));
  if (!isUuid(clientId)) return refused(refuseNotFound(['clientId']));
  const target = clientId.toLowerCase();
  const form = questionnaireForm(request.form);
  if (typeof form !== 'string') return refused(form);
  if (form === WEBSITE_ONBOARDING)
    return await submitWebsite(tx, context, target, request.operationId);
  const submitted = await submitVoiceQuestionnaire(tx, {
    clientId: target,
    actorId: context.session.actorId,
    operationId: request.operationId,
  });
  if (!submitted.ok) return refused(submitted.refusal);
  return applied(submitted.recordId, null, {
    clientId: target,
    submissionId: submitted.submissionId,
    version: submitted.version,
  });
}
