// SPDX-License-Identifier: AGPL-3.0-only
//
// The questionnaire commands' `form`: `brand_voice` (the default, sent or left out) or
// `website_onboarding`, the client's website onboarding questionnaire. `questionnaire.answer`
// and `questionnaire.submit` hand a website request here after the envelope has asked
// `questionnaire:write` of that client (party scope), as for a brand voice one: the same key,
// gate class, archive rule and replay. The stores lock the client and keep the website answers
// on their own record (`core-records/src/voice/website-store.ts`). The applied detail names the
// client, the form, the record or submission and the question or version, never an answer.

import {
  saveWebsiteAnswer,
  submitWebsiteQuestionnaire,
  type TenantQuery,
} from '../../../core-records/src/index.ts';
import type { CommandContext } from './context.ts';
import { invalid } from './operands.ts';
import { applied, refused, type HandlerOutcome } from './outcome.ts';
import type { CommandRefusal } from './refusal.ts';

export const BRAND_VOICE = 'brand_voice';
export const WEBSITE_ONBOARDING = 'website_onboarding';
export type QuestionnaireForm = typeof BRAND_VOICE | typeof WEBSITE_ONBOARDING;

const FORM_FIX = 'Send form as brand_voice or website_onboarding, or leave it out for brand_voice.';

/** The form a request names, brand voice when it names none; a refusal for anything else. */
export function questionnaireForm(form: unknown): QuestionnaireForm | CommandRefusal {
  if (form === undefined || form === BRAND_VOICE) return BRAND_VOICE;
  if (form === WEBSITE_ONBOARDING) return WEBSITE_ONBOARDING;
  return invalid('form', FORM_FIX);
}

export interface WebsiteAnswerRequest {
  readonly operationId: string;
  readonly version: unknown;
  readonly questionCode: unknown;
  readonly value: unknown;
}

/** One website answer saved on the client's website record. */
export async function answerWebsite(
  tx: TenantQuery,
  context: CommandContext,
  clientId: string,
  request: WebsiteAnswerRequest,
): Promise<HandlerOutcome> {
  const saved = await saveWebsiteAnswer(tx, {
    clientId,
    version: request.version,
    questionCode: request.questionCode,
    value: request.value,
    actorId: context.session.actorId,
    operationId: request.operationId,
  });
  if (!saved.ok) return refused(saved.refusal);
  return applied(saved.recordId, saved.revision, {
    clientId,
    form: WEBSITE_ONBOARDING,
    recordId: saved.recordId,
    version: saved.version,
    questionCode: saved.questionCode,
    changed: saved.changed,
  });
}

/** The client's website answers submitted, as they stand. */
export async function submitWebsite(
  tx: TenantQuery,
  context: CommandContext,
  clientId: string,
  operationId: string,
): Promise<HandlerOutcome> {
  const submitted = await submitWebsiteQuestionnaire(tx, {
    clientId,
    actorId: context.session.actorId,
    operationId,
  });
  if (!submitted.ok) return refused(submitted.refusal);
  return applied(submitted.recordId, null, {
    clientId,
    form: WEBSITE_ONBOARDING,
    submissionId: submitted.submissionId,
    version: submitted.version,
  });
}
