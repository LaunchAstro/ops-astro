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

import { refuseCommand, type CommandRefusal } from '../register.ts';
import type { TenantQuery } from '../tenancy/database.ts';
import { CURRENT_VOICE, lockVoiceAnswers } from './answers-store.ts';
import { voiceReadiness, type VoiceAnswers } from './rules.ts';

const NOT_FOUND = refuseCommand(
  'NOT_FOUND',
  ['clientId'],
  ['No client of this business has that id.'],
);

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
  | { readonly ok: false; readonly refusal: CommandRefusal };

/**
 * The client's answers submitted: the client locked, readiness checked against the current
 * definition, and one submission written holding the answers as they stand.
 */
export async function submitVoiceQuestionnaire(
  tx: TenantQuery,
  submit: VoiceSubmit,
): Promise<VoiceSubmitted> {
  const held = await lockVoiceAnswers(tx, submit.clientId);
  if (held === undefined) return { ok: false, refusal: NOT_FOUND };
  if (held.archived) return { ok: false, refusal: ARCHIVED };
  const readiness = voiceReadiness(CURRENT_VOICE, held.answers);
  if (!readiness.ready || held.recordId === null) {
    const { remaining, required, total } = readiness;
    return { ok: false, refusal: notReady(remaining, required, total) };
  }
  const [row] = await tx.query<{ readonly id: string }>(
    `insert into public.questionnaire_submissions
       (business_id, client_id, version, answers, record_revision, submitted_by_actor_id,
        operation_id)
     select $1, $2::uuid, $3, $4::text::jsonb, r.revision, $6, $7
       from public.records r
      where r.business_id = $1 and r.id = $5::uuid
     returning id::text as id`,
    [
      tx.businessId,
      submit.clientId,
      held.version,
      JSON.stringify(held.answers),
      held.recordId,
      submit.actorId,
      submit.operationId,
    ],
  );
  if (row === undefined) throw new Error('submitVoiceQuestionnaire: the brand voice record went');
  return { ok: true, submissionId: row.id, recordId: held.recordId, version: held.version };
}

/** One submission as `questionnaire.get` lists it; the snapshot only when asked. */
export interface VoiceSubmissionRead {
  readonly submissionId: string;
  readonly version: string;
  readonly submittedBy: string;
  readonly submittedAt: string;
  readonly answers?: VoiceAnswers;
}

/** A client's submissions, newest first, each with its snapshot when `withAnswers`. */
export async function listVoiceSubmissions(
  tx: TenantQuery,
  clientId: string,
  withAnswers: boolean,
): Promise<readonly VoiceSubmissionRead[]> {
  const rows = await tx.query<{
    readonly id: string;
    readonly version: string;
    readonly actor: string;
    readonly at: string;
    readonly answers: VoiceAnswers | null;
  }>(
    `select s.id::text as id, s.version, s.submitted_by_actor_id::text as actor,
            to_char(s.submitted_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as at,
            case when $3 then s.answers end as answers
       from public.questionnaire_submissions s
      where s.business_id = $1 and s.client_id = $2::uuid
      order by s.submitted_at desc, s.id desc`,
    [tx.businessId, clientId, withAnswers],
  );
  return rows.map((row) => {
    const listed = {
      submissionId: row.id,
      version: row.version,
      submittedBy: row.actor,
      submittedAt: row.at,
    };
    return withAnswers ? Object.assign(listed, { answers: row.answers ?? {} }) : listed;
  });
}
