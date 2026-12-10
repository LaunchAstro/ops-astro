// SPDX-License-Identifier: AGPL-3.0-only

import { refuseCommand, type CommandRefusal } from '../register.ts';
import type { TenantQuery } from '../tenancy/database.ts';
import { writeRecordData } from '../records/data-write.ts';
import { checkVoiceAnswer } from './check.ts';
import { questionnaireRelease } from './releases.ts';
import type { VoiceAnswer, VoiceAnswers } from './rules.ts';
import { keepChange, type VoiceChangeBy } from './voice-records.ts';
import { WEBSITE_ONBOARDING_FORM, type WebsiteDefinition } from './website-definition.ts';
import { makeWebsiteRecord, readWebsiteAnswers } from './website-store.ts';

type Refused = { readonly ok: false; readonly refusal: CommandRefusal };

export interface WebsiteImportCounts {
  readonly answers: number;
  readonly submission: boolean;
  readonly reason: 'copied' | 'already_copied' | 'already_answered';
}

interface Snapshot {
  readonly submittedAt: string;
  readonly answers: VoiceAnswers;
}

/** Prepared while the sections call holds the client row until its transaction ends. */
export type WebsiteImportPlan =
  | { readonly kind: 'skip'; readonly counts: WebsiteImportCounts }
  | {
      readonly kind: 'copy';
      readonly clientId: string;
      readonly definition: WebsiteDefinition;
      readonly answers: VoiceAnswers;
      readonly submission: Snapshot | null;
      readonly counts: WebsiteImportCounts;
    };

const object = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const invalid = (field: string): Refused => ({
  ok: false,
  refusal: refuseCommand(
    'FIELD_VALUE_INVALID',
    [field],
    [
      'Send website as { version, answers, submission }, with a released website version and answers keyed by question code.',
      'Submission is null or { submittedAt, answers }, with a real time no later than now.',
    ],
  ),
});

/** Reject unknown keys before the answer checker, whose messages include known question codes. */
function checkAnswers(
  definition: WebsiteDefinition,
  value: unknown,
  field: string,
): { readonly ok: true; readonly answers: VoiceAnswers } | Refused {
  if (!object(value)) return invalid(field);
  const codes = Object.keys(value);
  const known = new Set(definition.questions.map((question) => question.code));
  if (codes.length > known.size || codes.some((code) => !known.has(code))) return invalid(field);
  const answers: Record<string, VoiceAnswer> = {};
  for (const code of codes) {
    const checked = checkVoiceAnswer(definition, value as VoiceAnswers, code, value[code]);
    if (!checked.ok) {
      return {
        ok: false,
        refusal: refuseCommand('VOICE_ANSWER_REFUSED', [code], [checked.reason]),
      };
    }
    answers[code] = checked.value;
  }
  return { ok: true, answers };
}

/** A real, non-future instant; retain its fractional precision for Postgres. */
function instant(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const match =
    /^(\d{4})-(\d{2})-(\d{2})T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/u.exec(value);
  if (match === null) return undefined;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  if (year < 100 || month < 1 || month > 12 || day < 1 || day > lastDay) return undefined;
  const at = Date.parse(value);
  return Number.isFinite(at) && at <= Date.now() ? value : undefined;
}

function snapshot(
  definition: WebsiteDefinition,
  value: unknown,
): { readonly ok: true; readonly submission: Snapshot | null } | Refused {
  if (value === null) return { ok: true, submission: null };
  if (!object(value) || Object.keys(value).some((key) => !['submittedAt', 'answers'].includes(key)))
    return invalid('website.submission');
  const submittedAt = instant(value['submittedAt']);
  if (submittedAt === undefined) return invalid('website.submission.submittedAt');
  const checked = checkAnswers(definition, value['answers'], 'website.submission.answers');
  return checked.ok ? { ok: true, submission: { submittedAt, answers: checked.answers } } : checked;
}

/** An empty draft still has provenance through its copied submission. */
async function copiedEarlier(
  tx: TenantQuery,
  clientId: string,
  recordId: string,
): Promise<boolean> {
  const [row] = await tx.query<{ readonly copied: boolean }>(
    `select exists (
       select 1 from public.questionnaire_submissions s
        where s.business_id = $1 and s.client_id = $2::uuid
          and s.form = 'website_onboarding' and s.copied_from = 'voice_app'
     ) or exists (
       select 1 from public.record_field_changes c
       join public.operations o on o.business_id = c.business_id
         and o.actor_id = c.actor_id and o.operation_id = c.operation_id
        where c.business_id = $1 and c.record_id = $3::uuid
          and o.command = 'questionnaire.import' and o.result->'detail' ? 'website'
     ) as copied`,
    [tx.businessId, clientId, recordId],
  );
  return row?.copied === true;
}

/** Check source content independently of the destination and JSON key order. */
function checkedWebsite(
  clientId: string,
  value: unknown,
): { readonly ok: true; readonly plan: Extract<WebsiteImportPlan, { kind: 'copy' }> } | Refused {
  if (
    !object(value) ||
    Object.keys(value).some((key) => !['version', 'answers', 'submission'].includes(key))
  )
    return invalid('website');
  const version = value['version'];
  if (typeof version !== 'string') return invalid('website.version');
  const release = questionnaireRelease(WEBSITE_ONBOARDING_FORM, version);
  if (release === undefined) return invalid('website.version');
  const definition = release.definition as WebsiteDefinition;
  const draft = checkAnswers(definition, value['answers'], 'website.answers');
  if (!draft.ok) return draft;
  const submitted = snapshot(definition, value['submission']);
  if (!submitted.ok) return submitted;
  if (
    Object.keys(draft.answers).length === 0 &&
    Object.keys(submitted.submission?.answers ?? {}).length === 0
  )
    return invalid('website.answers');
  return {
    ok: true,
    plan: {
      kind: 'copy',
      clientId,
      definition,
      answers: draft.answers,
      submission: submitted.submission,
      counts: {
        answers: Object.keys(draft.answers).length,
        submission: submitted.submission !== null,
        reason: 'copied',
      },
    },
  };
}

/** Validate before any section writes. The caller owns the client-row lock. */
export async function prepareWebsiteImport(
  tx: TenantQuery,
  clientId: string,
  value: unknown,
): Promise<{ readonly ok: true; readonly plan: WebsiteImportPlan | null } | Refused> {
  if (value === undefined) return { ok: true, plan: null };
  const checked = checkedWebsite(clientId, value);
  if (!checked.ok) return checked;
  const held = await readWebsiteAnswers(tx, clientId, { lock: true });
  if (held === undefined)
    return {
      ok: false,
      refusal: refuseCommand(
        'NOT_FOUND',
        ['clientId'],
        ['No client of this business has that id.'],
      ),
    };
  if (held.archived)
    return {
      ok: false,
      refusal: refuseCommand(
        'CLIENT_ARCHIVED',
        ['clientId'],
        ['This client is archived, so nothing is copied onto it.'],
      ),
    };
  if (held.recordId !== null) {
    const copied = await copiedEarlier(tx, clientId, held.recordId);
    return {
      ok: true,
      plan: {
        kind: 'skip',
        counts: {
          answers: 0,
          submission: false,
          reason: copied ? 'already_copied' : 'already_answered',
        },
      },
    };
  }
  return checked;
}

/** Apply a validated plan in the same locked transaction as its other sections. */
export async function writeWebsiteImport(
  tx: TenantQuery,
  plan: WebsiteImportPlan,
  by: VoiceChangeBy,
): Promise<{ readonly recordId: string | null; readonly revision: number | null }> {
  if (plan.kind === 'skip') return { recordId: null, revision: null };
  const record = await makeWebsiteRecord(tx, plan.clientId, plan.definition);
  let revision = record.revision;
  if (Object.keys(plan.answers).length > 0) {
    const written = await writeRecordData(tx, record.recordId, 'data = data || $3::text::jsonb', [
      JSON.stringify(plan.answers),
    ]);
    if (written === undefined) throw new Error('website import: the new record was not written');
    revision = written.revision;
    for (const code of written.changed) {
      // oxlint-disable-next-line no-await-in-loop -- each field change belongs to this transaction
      await keepChange(tx, record, code, plan.answers[code], revision, by);
    }
  }
  if (plan.submission !== null) {
    // Bind the instant as text: the driver's timestamp serializer truncates it to milliseconds.
    await tx.query(
      `insert into public.questionnaire_submissions
         (business_id, client_id, form, version, answers, record_revision,
          submitted_by_actor_id, operation_id, submitted_at, copied_from, copied_at)
       values ($1, $2::uuid, 'website_onboarding', $3, $4::text::jsonb, $5, $6, $7,
               $8::text::timestamptz, 'voice_app', clock_timestamp())`,
      [
        tx.businessId,
        plan.clientId,
        plan.definition.version,
        JSON.stringify(plan.submission.answers),
        revision,
        by.actorId,
        by.operationId,
        plan.submission.submittedAt,
      ],
    );
  }
  return { recordId: record.recordId, revision };
}
