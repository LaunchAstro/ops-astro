// SPDX-License-Identifier: AGPL-3.0-only
//
// A client's website onboarding answers submitted, and what a read draws beside them: the
// client's website submissions and the prefill offers. A submit reads the website answers under
// the client row's lock, `for update`, the lock every website and brand voice answer takes before
// it writes (`website-store.ts`), so an answer saved meanwhile is wholly in the snapshot or wholly
// after it. It needs every shown required question met (`website-rules.ts`), a link question by a
// valid link on its hosts or by its fallback; short of that it is refused with the count still
// unmet and writes nothing. Otherwise it writes one append-only `questionnaire_submissions` row
// of form `website_onboarding`: the answers as they stand, the version, the record's revision,
// who and when. Submitting again adds a row; nothing is locked against later answers.
//
// Prefill offers are read from the same client's brand voice answers and earlier website answers
// only (`website-offers.ts`), never over a question answered now or in the latest website
// submission, and only ever offered: reading writes nothing. Who may reach which client is asked
// by the caller first; here another business's client and an id naming nothing are NOT_FOUND.

import { refuseCommand, type CommandRefusal } from '../register.ts';
import type { TenantQuery } from '../tenancy/database.ts';
import type { VoiceAnswers } from './rules.ts';
import { BRAND_VOICE_FORM, currentQuestionnaireRelease, questionnaireRelease } from './releases.ts';
import { answersIn, voiceRecordOf, type VoiceChangeBy } from './voice-records.ts';
import { WEBSITE_ONBOARDING_FORM, type WebsiteDefinition } from './website-definition.ts';
import { websiteOffers, type WebsiteOffer } from './website-offers.ts';
import { websiteReadiness } from './website-rules.ts';
import { readWebsiteAnswers, type WebsiteAnswersRead } from './website-store.ts';

/** The form a website submission is stored as, beside `brand_voice`. */
export const WEBSITE_SUBMISSION_FORM = 'website_onboarding';

type Refused = { readonly ok: false; readonly refusal: CommandRefusal };
const refusing = (refusal: CommandRefusal): Refused => ({ ok: false, refusal });

const NOT_FOUND = refuseCommand(
  'NOT_FOUND',
  ['clientId'],
  ['No client of this business has that id.'],
);

const ARCHIVED = refuseCommand(
  'CLIENT_ARCHIVED',
  ['clientId'],
  [
    'This client is archived, so its website onboarding answers read and are not submitted.',
    'Send client.unarchive to bring it back first.',
  ],
);

/** A release this build does not hold: nothing is due, so nothing submits. */
const UNRELEASED: WebsiteDefinition = {
  version: '',
  voiceVersion: '',
  questions: [],
  sections: [],
  prefill: [],
};

/** Answers short of a submit: the count of required questions still unmet, in plain words. */
function notReady(remaining: number, required: number): CommandRefusal {
  const questions = remaining === 1 ? 'question' : 'questions';
  return refuseCommand(
    'VOICE_NOT_READY',
    [],
    [
      `Answer ${remaining} more required ${questions}, then submit: all ${required} shown are needed.`,
      'Send questionnaire.answer with form website_onboarding for the required questions still blank.',
    ],
  );
}

export interface WebsiteSubmit extends VoiceChangeBy {
  readonly clientId: string;
}

export type WebsiteSubmitted =
  | {
      readonly ok: true;
      readonly submissionId: string;
      readonly recordId: string;
      readonly version: string;
    }
  | Refused;

/**
 * The client's website answers submitted: the client locked, every shown required question
 * checked against the release the client is on, and one submission written holding the answers
 * as they stand. Submitting again adds a row; nothing is locked against later answers.
 */
export async function submitWebsiteQuestionnaire(
  tx: TenantQuery,
  submit: WebsiteSubmit,
): Promise<WebsiteSubmitted> {
  const held = await readWebsiteAnswers(tx, submit.clientId, { lock: true });
  if (held === undefined) return refusing(NOT_FOUND);
  if (held.archived) return refusing(ARCHIVED);
  const release = questionnaireRelease(WEBSITE_ONBOARDING_FORM, held.version);
  const readiness = websiteReadiness(
    (release?.definition as WebsiteDefinition | undefined) ?? UNRELEASED,
    held.answers,
  );
  if (!readiness.ready || held.recordId === null || held.revision === null)
    return refusing(notReady(Math.max(1, readiness.remaining), readiness.required));
  const [row] = await tx.query<{ readonly id: string }>(
    `insert into public.questionnaire_submissions
       (business_id, client_id, form, version, answers, record_revision, submitted_by_actor_id,
        operation_id)
     values ($1, $2::uuid, $3, $4, $5::text::jsonb, $6, $7, $8)
     returning id::text as id`,
    [
      tx.businessId,
      submit.clientId,
      WEBSITE_SUBMISSION_FORM,
      held.version,
      JSON.stringify(held.answers),
      held.revision,
      submit.actorId,
      submit.operationId,
    ],
  );
  if (row === undefined) throw new Error('submitWebsiteQuestionnaire: the insert returned no row');
  return { ok: true, submissionId: row.id, recordId: held.recordId, version: held.version };
}

export interface WebsiteSubmissionRead {
  readonly submissionId: string;
  readonly version: string;
  readonly submittedBy: string;
  readonly submittedAt: string;
  readonly copiedFrom: string | null;
  readonly copiedAt: string | null;
  readonly answers?: VoiceAnswers;
}

/** A client's website submissions, newest first, each with its snapshot when `withAnswers`. */
export async function listWebsiteSubmissions(
  tx: TenantQuery,
  clientId: string,
  withAnswers: boolean,
): Promise<readonly WebsiteSubmissionRead[]> {
  const rows = await tx.query<{
    readonly id: string;
    readonly version: string;
    readonly actor: string;
    readonly at: string;
    readonly copied_from: string | null;
    readonly copied_at: string | null;
    readonly answers: VoiceAnswers | null;
  }>(
    `select s.id::text as id, s.version, s.submitted_by_actor_id::text as actor,
            to_char(s.submitted_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as at,
            s.copied_from,
            to_char(s.copied_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as copied_at,
            case when $3 then s.answers end as answers
       from public.questionnaire_submissions s
      where s.business_id = $1 and s.client_id = $2::uuid and s.form = $4
      order by s.submitted_at desc, s.id desc`,
    [tx.businessId, clientId, withAnswers, WEBSITE_SUBMISSION_FORM],
  );
  return rows.map((row) => {
    const listed = {
      submissionId: row.id,
      version: row.version,
      submittedBy: row.actor,
      submittedAt: row.at,
      copiedFrom: row.copied_from,
      copiedAt: row.copied_at,
    };
    return withAnswers ? Object.assign(listed, { answers: row.answers ?? {} }) : listed;
  });
}

/**
 * The prefill offers for a client's website answers: from that client's own brand voice answers
 * and earlier website answers only, never over a question answered now or in the latest
 * website submission, and none for an archived client, whose answers cannot be saved. Read
 * only; nothing is written.
 */
export async function readWebsiteOffers(
  tx: TenantQuery,
  held: WebsiteAnswersRead,
): Promise<Readonly<Record<string, WebsiteOffer>>> {
  const definition = questionnaireRelease(WEBSITE_ONBOARDING_FORM, held.version)?.definition as
    WebsiteDefinition | undefined;
  if (definition === undefined || held.archived) return {};
  const voice = await voiceRecordOf(tx, held.clientId);
  const voiceDefinition =
    voice === undefined
      ? currentQuestionnaireRelease(BRAND_VOICE_FORM).definition
      : questionnaireRelease(BRAND_VOICE_FORM, voice.version)?.definition;
  const [latest] = await tx.query<{ readonly answers: VoiceAnswers }>(
    `select s.answers from public.questionnaire_submissions s
      where s.business_id = $1 and s.client_id = $2::uuid and s.form = $3
      order by s.submitted_at desc, s.id desc limit 1`,
    [tx.businessId, held.clientId, WEBSITE_SUBMISSION_FORM],
  );
  return websiteOffers(
    definition,
    voiceDefinition ?? { version: '', questions: [], sections: [] },
    voiceDefinition === undefined ? {} : answersIn(voice),
    held.answers,
    latest?.answers ?? {},
  );
}
