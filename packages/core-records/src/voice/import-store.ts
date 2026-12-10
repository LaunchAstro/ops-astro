// SPDX-License-Identifier: AGPL-3.0-only
//
// One voice app space copied onto its Ops Astro client (`questionnaire.import`). The client row
// is locked first, `for update`, the lock every answer, submit and archive takes, so a copy and
// a client's own first answer never cross: whichever waits finds the other done. A client of
// another business or an id naming nothing is NOT_FOUND, an archived client is refused, and a
// client that already has a brand voice record is refused, so a copy never overwrites and a
// second run copies nothing. The refusal says which: copied by an earlier run, when any field of
// the client's records was written under an operation of this command that copied brand voice
// answers, by the same actor (`copiedEarlier`), or answered here. A roadmap copied by the
// command's sections call before any brand voice answers counts as answered here. So a run sent again after an answer was lost on the way
// back tells its operator the space is already across. Every answer is checked
// against the current questionnaire with the space's other answers, as an answer is when the
// client gives it; one refused answer refuses the whole space and writes nothing. A key naming
// no question is refused naming `answers`, never the key, which is the file's text.
//
// A dry run stops there and writes nothing. An apply makes the brand voice record and its
// link, writes the answers and the unmapped answers (`VOICE_UNMAPPED_FIELD`, owned by this
// command alone, so it reads and never changes), keeps each written field's change by whom and
// under which operation, and, when the space was submitted in the voice app, writes one
// submission holding the answers, at the voice app's time, marked copied from it. Nothing here
// reads or writes the voice app or the export it came from.

import { refuseCommand, type CommandRefusal } from '../register.ts';
import type { TenantQuery } from '../tenancy/database.ts';
import { writeRecordData } from '../records/data-write.ts';
import { checkVoiceAnswer } from './check.ts';
import { voiceQuestion, type VoiceAnswer, type VoiceAnswers } from './rules.ts';
import {
  CURRENT_VOICE,
  VOICE_IMPORT_OPERATION,
  VOICE_UNMAPPED_FIELD,
  readVoiceAnswers,
  type VoiceUnmapped,
} from './answers-store.ts';
import { makeVoiceRecord } from './voice-records.ts';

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
    'This client is archived, so no answers are copied onto it.',
    'Send client.unarchive to bring it back first, then copy its space again.',
  ],
);

const ANSWERED = refuseCommand(
  'VOICE_ALREADY_ANSWERED',
  ['clientId'],
  [
    'This client already has brand voice answers in Ops Astro, so nothing is copied over them.',
    'Leave this space out of the copy: the client answers in Ops Astro now.',
  ],
);

const COPIED_EARLIER = refuseCommand(
  'VOICE_ALREADY_COPIED',
  ['clientId'],
  [
    'An earlier run already copied this client’s voice app answers, so nothing is copied twice.',
    'Nothing more to do for this space: its answers are in Ops Astro.',
  ],
);

export interface VoiceImport {
  readonly clientId: string;
  readonly answers: Readonly<Record<string, unknown>>;
  readonly unmapped: readonly VoiceUnmapped[];
  /** The voice app's latest submission time, ISO 8601, or null when it was never submitted. */
  readonly submittedAt: string | null;
  readonly apply: boolean;
  readonly actorId: string;
  readonly operationId: string;
}

export type VoiceImported =
  | {
      readonly ok: true;
      /** The brand voice record written; null for a dry run. */
      readonly recordId: string | null;
      readonly revision: number | null;
      readonly answers: number;
      readonly unmapped: number;
      readonly submission: boolean;
    }
  | Refused;

// A key that names no question is the file's own text, so its refusal names the field, never it.
const UNKNOWN_QUESTION = refuseCommand(
  'VOICE_ANSWER_REFUSED',
  ['answers'],
  [
    `An answer is keyed by a code that is not a question in ${CURRENT_VOICE.version}.`,
    'Map it to a question code, or send it in unmapped with its old code, question and answer.',
  ],
);

/** The space's answers checked against the current questionnaire, or the first refusal. */
function checked(
  answers: Readonly<Record<string, unknown>>,
): { readonly ok: true; readonly answers: VoiceAnswers } | Refused {
  const given = answers as VoiceAnswers;
  const kept: Record<string, VoiceAnswer> = {};
  for (const [code, value] of Object.entries(answers)) {
    if (voiceQuestion(CURRENT_VOICE, code) === undefined) return refusing(UNKNOWN_QUESTION);
    const check = checkVoiceAnswer(CURRENT_VOICE, given, code, value);
    if (!check.ok) {
      return refusing(refuseCommand('VOICE_ANSWER_REFUSED', [check.questionCode], [check.reason]));
    }
    kept[code] = check.value;
  }
  return { ok: true, answers: kept };
}

/** The unmapped answers' field, on the business's brand voice type, owned by the import. */
async function installUnmappedField(tx: TenantQuery): Promise<void> {
  await tx.query(
    `insert into public.field_defs
       (business_id, id, record_type_id, key, label, value_type, slot, write_mode,
        owning_operation, escalating_operation, visibility_class, searchable,
        unique_value, origin)
     select t.business_id, gen_random_uuid(), t.id, $2, 'Voice app answers with no question here',
            'json', null, 'operation', array[$3]::text[], null, 'internal', false, false, 'preset'
       from public.record_types t
      where t.business_id = $1 and t.key = 'brand_voice'
     on conflict (business_id, record_type_id, key) do nothing`,
    [tx.businessId, VOICE_UNMAPPED_FIELD, VOICE_IMPORT_OPERATION],
  );
}

/** Each written field's change, from nothing, by whom and under which operation. */
async function keepChanges(
  tx: TenantQuery,
  recordId: string,
  written: Readonly<Record<string, unknown>>,
  keys: readonly string[],
  revision: number,
  copy: VoiceImport,
): Promise<void> {
  await tx.query(
    `insert into public.record_field_changes
       (business_id, record_id, field_key, old_value, new_value, revision, actor_id, operation_id)
     select $1, $2::uuid, k.key, null, $3::text::jsonb -> k.key, $5, $6, $7
       from unnest($4::text[]) as k (key)`,
    [
      tx.businessId,
      recordId,
      JSON.stringify(written),
      keys,
      revision,
      copy.actorId,
      copy.operationId,
    ],
  );
}

/**
 * Whether an earlier `questionnaire.import` copied brand voice answers onto these records: a
 * field change kept under an operation registered for this command, by the actor who made the
 * change, whose kept result counts copied answers. The operation register is keyed per business
 * and actor, so another person's operation under the same id never counts. A brand voice copy
 * always writes at least one field, so every applied copy leaves this mark, with or without a
 * submission or unmapped answers; a sections call's result counts no answers, so a roadmap it
 * copied never does.
 */
async function copiedEarlier(tx: TenantQuery, recordIds: readonly string[]): Promise<boolean> {
  const [row] = await tx.query<{ readonly copied: boolean }>(
    `select exists (
       select 1
         from public.record_field_changes c
         join public.operations o
           on o.business_id = c.business_id and o.actor_id = c.actor_id
          and o.operation_id = c.operation_id
        where c.business_id = $1 and c.record_id = any($2::uuid[]) and o.command = $3
          and o.result -> 'detail' -> 'answers' is not null
     ) as copied`,
    [tx.businessId, recordIds, VOICE_IMPORT_OPERATION],
  );
  return row?.copied === true;
}

/** One voice app space copied onto its client, or checked only when `apply` is false. */
export async function importVoiceSpace(tx: TenantQuery, copy: VoiceImport): Promise<VoiceImported> {
  const held = await readVoiceAnswers(tx, copy.clientId, { lock: true });
  if (held === undefined) return refusing(NOT_FOUND);
  if (held.archived) return refusing(ARCHIVED);
  if (held.recordId !== null) {
    const records = [held.recordId, ...held.earlier.map((record) => record.recordId)];
    return refusing((await copiedEarlier(tx, records)) ? COPIED_EARLIER : ANSWERED);
  }
  const check = checked(copy.answers);
  if (!check.ok) return check;
  const { answers } = check;
  const counts = {
    answers: Object.keys(answers).length,
    unmapped: copy.unmapped.length,
    submission: copy.submittedAt !== null,
  };
  if (!copy.apply) return { ok: true, recordId: null, revision: null, ...counts };

  const record = await makeVoiceRecord(tx, copy.clientId, CURRENT_VOICE);
  if (copy.unmapped.length > 0) await installUnmappedField(tx);
  const fields: Record<string, unknown> = { ...answers };
  if (copy.unmapped.length > 0) fields[VOICE_UNMAPPED_FIELD] = copy.unmapped;
  const written = await writeRecordData(tx, record.recordId, 'data = data || $3::text::jsonb', [
    JSON.stringify(fields),
  ]);
  if (written === undefined) throw new Error('importVoiceSpace: the new record was not written');
  await keepChanges(tx, record.recordId, fields, written.changed, written.revision, copy);
  if (copy.submittedAt !== null) {
    await tx.query(
      `insert into public.questionnaire_submissions
         (business_id, client_id, version, answers, record_revision, submitted_by_actor_id,
          operation_id, submitted_at, copied_from, copied_at)
       values ($1, $2::uuid, $3, $4::text::jsonb, $5, $6, $7, $8::timestamptz, 'voice_app',
               clock_timestamp())`,
      [
        tx.businessId,
        copy.clientId,
        CURRENT_VOICE.version,
        JSON.stringify(answers),
        written.revision,
        copy.actorId,
        copy.operationId,
        copy.submittedAt,
      ],
    );
  }
  return { ok: true, recordId: record.recordId, revision: written.revision, ...counts };
}

export * from './import-sections-store.ts';
