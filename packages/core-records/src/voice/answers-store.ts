// SPDX-License-Identifier: AGPL-3.0-only
//
// A client's brand voice answers on the client's record (#2715, spec #2712). The answers live
// in a record of the `agency` preset's `brand_voice` type, one field per v5 question code
// (value json, owned by `questionnaire.answer`) and the questionnaire version, joined to the
// client's record by one `brand_voice` link. Metadata rows only (ADR 0030): the type, its
// fields and the link are rows of the records engine's existing tables, so nothing here
// changes the field store, link conformance or `record.update`.
//
// A business gets the type with its first answer (`brand-voice-type.ts`), as a service type
// comes with the first service; migration `20261208235500_brand_voice_record` writes the same
// rows for the businesses installed before it. Every write locks the client row first, `for
// update`, as `client.archive` and `record.update` lock it, so two first answers on one client
// make one record and one link, and an archive and an answer never cross. The answer is
// checked against the definition with the client's other answers (`check.ts`), and each
// changed field's old and new value is kept in `record_field_changes`, by whom and when.
//
// Not exported from `voice/index.ts`, which is pure for the web. Who may reach which client is
// asked by the caller first; here another business's client, a task and nothing are NOT_FOUND.

import { refuseCommand, type CommandRefusal } from '../register.ts';
import type { TenantQuery } from '../tenancy/database.ts';
import { writeRecordData } from '../records/data-write.ts';
import { checkVoiceAnswer } from './check.ts';
import type { VoiceDefinition } from './definition.ts';
import type { VoiceAnswer, VoiceAnswers } from './rules.ts';
import {
  BRAND_VOICE_LINK,
  BRAND_VOICE_TYPE_KEY,
  CURRENT_VOICE,
  VOICE_VERSION_FIELD,
  installBrandVoiceType,
} from './brand-voice-type.ts';

export * from './brand-voice-type.ts';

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
    'This client is archived, so its brand voice answers read and do not change.',
    'Send client.unarchive to bring it back first.',
  ],
);

const refuseAnswer = (questionCode: string, reason: string): Refused =>
  refusing(refuseCommand('VOICE_ANSWER_REFUSED', [questionCode], [reason]));

interface ClientRow {
  readonly archived: boolean;
}

/** The client of this business, locked for a write when asked; undefined for none. */
async function clientOf(
  tx: TenantQuery,
  clientId: string,
  lock: boolean,
): Promise<ClientRow | undefined> {
  const [row] = await tx.query<ClientRow>(
    `select c.archived_at is not null as archived
       from public.clients c
       join public.records r on r.business_id = c.business_id and r.id = c.id and r.deleted_at is null
       join public.record_types t
         on t.business_id = r.business_id and t.id = r.record_type_id and t.key = 'client'
      where c.business_id = $1 and c.id = $2::uuid
      ${lock ? 'for update of c' : ''}`,
    [tx.businessId, clientId],
  );
  return row;
}

interface VoiceRecord {
  readonly recordId: string;
  readonly data: Readonly<Record<string, unknown>>;
  /** The record's revision, read in the same statement as its data. */
  readonly revision: number;
}

/** The client's brand voice record, through its link, or undefined before the first answer. */
async function voiceRecordOf(tx: TenantQuery, clientId: string): Promise<VoiceRecord | undefined> {
  const [row] = await tx.query<{
    readonly id: string;
    readonly data: Record<string, unknown>;
    readonly revision: string;
  }>(
    `select r.id::text as id, r.data, r.revision::text as revision
       from public.record_links l
       join public.records r
         on r.business_id = l.business_id and r.id = l.to_record_id and r.deleted_at is null
       join public.record_types t
         on t.business_id = r.business_id and t.id = r.record_type_id and t.key = $3
      where l.business_id = $1 and l.link_type = $3 and l.from_record_id = $2::uuid
        and l.ended_at is null
      order by l.created_at, l.id
      limit 1`,
    [tx.businessId, clientId, BRAND_VOICE_TYPE_KEY],
  );
  return row === undefined
    ? undefined
    : { recordId: row.id, data: row.data, revision: Number(row.revision) };
}

/** The answers a record holds, by question code: every field but the version. */
function answersIn(
  definition: VoiceDefinition,
  data: Readonly<Record<string, unknown>>,
): VoiceAnswers {
  const answers: Record<string, VoiceAnswer> = {};
  for (const question of definition.questions) {
    if (Object.hasOwn(data, question.code))
      answers[question.code] = data[question.code] as VoiceAnswer;
  }
  return answers;
}

/** A new brand voice record for the client and its link, both made under the client's lock. */
async function makeVoiceRecord(
  tx: TenantQuery,
  clientId: string,
  version: string,
): Promise<VoiceRecord> {
  await installBrandVoiceType(tx);
  const [made] = await tx.query<{ readonly id: string; readonly revision: string }>(
    `insert into public.records (business_id, id, record_type_id, data)
     select $1, gen_random_uuid(), t.id, jsonb_build_object($3::text, $4::text)
       from public.record_types t
      where t.business_id = $1 and t.key = $2
     returning id::text as id, revision::text as revision`,
    [tx.businessId, BRAND_VOICE_TYPE_KEY, VOICE_VERSION_FIELD, version],
  );
  if (made === undefined)
    throw new Error('makeVoiceRecord: the brand voice type was not installed');
  await tx.query(
    `insert into public.record_links (business_id, id, link_type, from_record_id, to_record_id)
     values ($1, gen_random_uuid(), $2, $3::uuid, $4::uuid)`,
    [tx.businessId, BRAND_VOICE_LINK, clientId, made.id],
  );
  return {
    recordId: made.id,
    data: { [VOICE_VERSION_FIELD]: version },
    revision: Number(made.revision),
  };
}

export interface VoiceAnswerSave {
  readonly clientId: string;
  readonly version: unknown;
  readonly questionCode: unknown;
  readonly value: unknown;
  readonly actorId: string;
  readonly operationId: string;
}

export type VoiceAnswerSaved =
  | {
      readonly ok: true;
      readonly recordId: string;
      readonly revision: number;
      readonly questionCode: string;
      /** False when the value sent is the one already held. */
      readonly changed: boolean;
    }
  | Refused;

/** One changed answer's old and new value, by whom, under which operation, at which revision. */
async function keepChange(
  tx: TenantQuery,
  record: VoiceRecord,
  code: string,
  value: unknown,
  revision: number,
  save: VoiceAnswerSave,
): Promise<void> {
  const before = Object.hasOwn(record.data, code) ? record.data[code] : null;
  await tx.query(
    `insert into public.record_field_changes
       (business_id, record_id, field_key, old_value, new_value, revision, actor_id, operation_id)
     values ($1, $2::uuid, $3, $4::text::jsonb, $5::text::jsonb, $6, $7, $8)`,
    [
      tx.businessId,
      record.recordId,
      code,
      before === null ? null : JSON.stringify(before),
      JSON.stringify(value),
      revision,
      save.actorId,
      save.operationId,
    ],
  );
}

/**
 * One answer saved on the client's brand voice record: the client locked, the answer checked
 * against the current definition, the record and its link made on the first answer, and the
 * old and new value kept when it changed. Last write wins per question.
 */
export async function saveVoiceAnswer(
  tx: TenantQuery,
  save: VoiceAnswerSave,
): Promise<VoiceAnswerSaved> {
  const client = await clientOf(tx, save.clientId, true);
  if (client === undefined) return refusing(NOT_FOUND);
  if (client.archived) return refusing(ARCHIVED);
  const definition = CURRENT_VOICE;
  const code = typeof save.questionCode === 'string' ? save.questionCode : '';
  if (save.version !== definition.version) {
    return refuseAnswer(code, `${code}: answer the current questionnaire, ${definition.version}`);
  }
  const held = await voiceRecordOf(tx, save.clientId);
  if (held !== undefined && held.data[VOICE_VERSION_FIELD] !== definition.version) {
    return refuseAnswer(
      code,
      `${code}: this client's answers are on another questionnaire version`,
    );
  }
  const checked = checkVoiceAnswer(
    definition,
    answersIn(definition, held?.data ?? {}),
    code,
    save.value,
  );
  if (!checked.ok) return refuseAnswer(checked.questionCode, checked.reason);
  const record = held ?? (await makeVoiceRecord(tx, save.clientId, definition.version));
  const written = await writeRecordData(tx, record.recordId, 'data = data || $3::text::jsonb', [
    JSON.stringify({ [code]: checked.value }),
  ]);
  if (written === undefined) return refusing(NOT_FOUND);
  const changed = written.changed.includes(code);
  if (changed) await keepChange(tx, record, code, checked.value, written.revision, save);
  return {
    ok: true,
    recordId: record.recordId,
    revision: written.revision,
    questionCode: code,
    changed,
  };
}

export interface VoiceAnswersRead {
  readonly clientId: string;
  readonly archived: boolean;
  readonly version: string;
  /** The brand voice record, or null before the client's first answer. */
  readonly recordId: string | null;
  /** That record's revision, read with its answers; null before the first answer. */
  readonly revision: number | null;
  readonly answers: VoiceAnswers;
}

/** A client's brand voice answers as held, or undefined for no client of this business. */
export async function readVoiceAnswers(
  tx: TenantQuery,
  clientId: string,
): Promise<VoiceAnswersRead | undefined> {
  return await heldVoiceAnswers(tx, clientId, false);
}

/**
 * The same, read under the client row's lock, `for update`, as every answer writes under it:
 * a submit's snapshot (`submissions-store.ts`, #2716) holds no answer half-saved.
 */
export async function lockVoiceAnswers(
  tx: TenantQuery,
  clientId: string,
): Promise<VoiceAnswersRead | undefined> {
  return await heldVoiceAnswers(tx, clientId, true);
}

async function heldVoiceAnswers(
  tx: TenantQuery,
  clientId: string,
  lock: boolean,
): Promise<VoiceAnswersRead | undefined> {
  const client = await clientOf(tx, clientId, lock);
  if (client === undefined) return undefined;
  const held = await voiceRecordOf(tx, clientId);
  const version =
    typeof held?.data[VOICE_VERSION_FIELD] === 'string'
      ? held.data[VOICE_VERSION_FIELD]
      : CURRENT_VOICE.version;
  return {
    clientId,
    archived: client.archived,
    version,
    recordId: held?.recordId ?? null,
    revision: held?.revision ?? null,
    answers: answersIn(CURRENT_VOICE, held?.data ?? {}),
  };
}

/** The client's brand voice record id, for the client record read; null before the first answer. */
export async function brandVoiceRecordId(
  tx: TenantQuery,
  clientId: string,
): Promise<string | null> {
  return (await voiceRecordOf(tx, clientId))?.recordId ?? null;
}
