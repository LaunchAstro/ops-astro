// SPDX-License-Identifier: AGPL-3.0-only
//
// A client's brand voice questionnaire submitted (#2716, spec #2712; CS-11.25). A submit reads
// the client's answers under the client row's lock, `for update`, the lock every answer takes
// before it writes (`answers-store.ts`), so an answer saved meanwhile is wholly in the
// snapshot or wholly after it. Below 80 percent of the questions answered it is refused with
// the count still needed and writes nothing; otherwise it writes one append-only row of
// `questionnaire_submissions` (migration 20261209002000): the answers as they stand, the
// version, the brand voice record's revision, who and when. Submitting again adds a row, and
// nothing is locked against later answers. The application role may never change or remove a
// submission.
//
// Who may reach which client is asked by the caller first; here another business's client and
// an id naming nothing are NOT_FOUND.

import { pendingReferenceRefusal } from './references.ts';
import { refuseCommand, type CommandRefusal } from '../register.ts';
import { CLIENT_NOT_FOUND, refusing, type Refused } from './store-refusals.ts';
import type { TenantQuery } from '../tenancy/database.ts';
import { readVoiceAnswers } from './answers-store.ts';
import type { VoiceDefinition } from './definition.ts';
import { BRAND_VOICE_FORM, questionnaireRelease } from './releases.ts';
import { voiceReadiness, type VoiceAnswers } from './rules.ts';

const ARCHIVED = refuseCommand(
  'CLIENT_ARCHIVED',
  ['clientId'],
  [
    'This client is archived, so its brand voice answers read and are not submitted.',
    'Send client.unarchive to bring it back first.',
  ],
);

/** The refusal for answers short of a submit, with the count still needed in plain words. */
function notReady(remaining: number, required: number, total: number): CommandRefusal {
  const questions = remaining === 1 ? 'question' : 'questions';
  return refuseCommand(
    'VOICE_NOT_READY',
    [],
    [
      `Answer ${remaining} more ${questions}, then submit: ${required} of the ${total} are needed.`,
      'Send questionnaire.answer for questions still blank.',
    ],
  );
}

/** A release this build does not hold: nothing counts, so nothing submits. */
const UNRELEASED: VoiceDefinition = { version: '', questions: [], sections: [] };

export interface VoiceSubmit {
  readonly clientId: string;
  readonly actorId: string;
  readonly operationId: string;
}

export type VoiceSubmitted =
  | {
      readonly ok: true;
      readonly submissionId: string;
      /** The client's brand voice record, which the submission snapshots. */
      readonly recordId: string;
      readonly version: string;
    }
  | Refused;

/**
 * The client's answers submitted: the client locked, readiness checked against the release the
 * client is on, and one submission written holding the answers as they stand.
 */
export async function submitVoiceQuestionnaire(
  tx: TenantQuery,
  submit: VoiceSubmit,
): Promise<VoiceSubmitted> {
  const held = await readVoiceAnswers(tx, submit.clientId, { lock: true });
  if (held === undefined) return refusing(CLIENT_NOT_FOUND);
  if (held.archived) return refusing(ARCHIVED);
  const pending = await pendingReferenceRefusal(tx, submit.clientId, submit.actorId);
  if (pending !== undefined) return refusing(pending);
  const release = questionnaireRelease(BRAND_VOICE_FORM, held.version);
  const readiness = voiceReadiness(release?.definition ?? UNRELEASED, held.answers);
  if (!readiness.ready || held.recordId === null || held.revision === null) {
    const { remaining, required, total } = readiness;
    return refusing(notReady(remaining, required, total));
  }
  const [row] = await tx.query<{ readonly id: string }>(
    `insert into public.questionnaire_submissions
       (business_id, client_id, version, answers, record_revision, submitted_by_actor_id,
        operation_id)
     values ($1, $2::uuid, $3, $4::text::jsonb, $5, $6, $7)
     returning id::text as id`,
    [
      tx.businessId,
      submit.clientId,
      held.version,
      JSON.stringify(held.answers),
      held.revision,
      submit.actorId,
      submit.operationId,
    ],
  );
  if (row === undefined) throw new Error('submitVoiceQuestionnaire: the insert returned no row');
  return { ok: true, submissionId: row.id, recordId: held.recordId, version: held.version };
}

/** One submission as `questionnaire.get` lists it; the snapshot only when asked. */
export interface VoiceSubmissionRead {
  readonly submissionId: string;
  readonly version: string;
  readonly submittedBy: string;
  readonly submittedAt: string;
  /** Where a copied submission came from (`voice_app`), and when it was copied; else null. */
  readonly copiedFrom: string | null;
  readonly copiedAt: string | null;
  readonly answers?: VoiceAnswers;
}

/** The form a submission is stored as (`questionnaire_submissions.form`). */
type SubmissionForm = 'brand_voice' | 'website_onboarding';

/** A client's submissions of one form, newest first, each with its snapshot when `withAnswers`. */
export async function listSubmissions(
  tx: TenantQuery,
  form: SubmissionForm,
  clientId: string,
  withAnswers: boolean,
): Promise<readonly VoiceSubmissionRead[]> {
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
    [tx.businessId, clientId, withAnswers, form],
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

/** A client's brand voice submissions, newest first, each with its snapshot when `withAnswers`. */
export const listVoiceSubmissions = async (
  tx: TenantQuery,
  clientId: string,
  withAnswers: boolean,
): Promise<readonly VoiceSubmissionRead[]> =>
  await listSubmissions(tx, 'brand_voice', clientId, withAnswers);
