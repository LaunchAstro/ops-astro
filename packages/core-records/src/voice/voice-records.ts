// SPDX-License-Identifier: AGPL-3.0-only
//
// The rows a client's questionnaire answers live in, shared by the stores of both forms: the
// client row and its lock, the client's records of one form through their links, the answers one
// record holds, a new record and its link, and one changed answer's history row. Each form names
// its own type and link (`QuestionnaireRecords`). Not exported from any barrel; the stores are
// the way in.
//
// A client has one brand voice record per questionnaire release its answers were given on: the
// first answer makes the first, and each upgrade makes one for the later release and leaves the
// earlier as it was, read only. Every link stays live (a brand voice link never ends), so the
// client's current record is the one whose release stands latest in the registry
// (`releases.ts`); the rest are its earlier answers, latest first. A record of a release this
// build does not hold was made by a later build, so it stands above every release held here:
// this build then refuses answers and submits for that client rather than take them on an
// earlier record the later build has moved the client off.

import type { TenantQuery } from '../tenancy/database.ts';
import type { VoiceDefinition } from './definition.ts';
import type { VoiceAnswer, VoiceAnswers } from './rules.ts';
import { BRAND_VOICE_FORM, questionnaireRelease, releaseRank } from './releases.ts';
import { BRAND_VOICE_RECORDS } from './brand-voice-type.ts';
import {
  VOICE_VERSION_FIELD,
  installQuestionnaireType,
  type QuestionnaireRecords,
} from './questionnaire-type.ts';

export interface ClientRow {
  readonly archived: boolean;
}

/** The client of this business, locked for a write when asked; undefined for none. */
export async function clientOf(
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

export interface VoiceRecord {
  readonly recordId: string;
  readonly data: Readonly<Record<string, unknown>>;
  /** The record's revision, read in the same statement as its data. */
  readonly revision: number;
  /** The questionnaire release the record's answers were given on. */
  readonly version: string;
}

/** A record's standing: its release's rank, above them all for a release this build lacks. */
function rankOf(form: string, record: VoiceRecord): number {
  if (record.version === '') return -1;
  const rank = releaseRank(form, record.version);
  return rank === -1 ? Number.MAX_SAFE_INTEGER : rank;
}

/**
 * The client's records of one form through their links, the latest release first (one release
 * made twice, which the client lock prevents, reads oldest first); none before the first answer.
 */
export async function questionnaireRecordsOf(
  tx: TenantQuery,
  { form, key }: QuestionnaireRecords,
  clientId: string,
): Promise<readonly VoiceRecord[]> {
  const rows = await tx.query<{
    readonly id: string;
    readonly data: Record<string, unknown>;
    readonly revision: string;
  }>(
    `select r.id::text as id, r.data, r.revision::text as revision
       from public.live_record_links l
       join public.records r
         on r.business_id = l.business_id and r.id = l.to_record_id and r.deleted_at is null
       join public.record_types t
         on t.business_id = r.business_id and t.id = r.record_type_id and t.key = $3
      where l.business_id = $1 and l.link_type = $3 and l.from_record_id = $2::uuid
      order by l.created_at, l.id`,
    [tx.businessId, clientId, key],
  );
  const records = rows.map((row) => ({
    recordId: row.id,
    data: row.data,
    revision: Number(row.revision),
    version: typeof row.data[VOICE_VERSION_FIELD] === 'string' ? row.data[VOICE_VERSION_FIELD] : '',
  }));
  return records.toSorted((one, other) => rankOf(form, other) - rankOf(form, one));
}

/** The client's brand voice records, the latest release first. */
export const voiceRecordsOf = async (
  tx: TenantQuery,
  clientId: string,
): Promise<readonly VoiceRecord[]> =>
  await questionnaireRecordsOf(tx, BRAND_VOICE_RECORDS, clientId);

/** The client's current brand voice record, or undefined before the first answer. */
export async function voiceRecordOf(
  tx: TenantQuery,
  clientId: string,
): Promise<VoiceRecord | undefined> {
  return (await voiceRecordsOf(tx, clientId))[0];
}

/** The answers a record holds under these question codes, in their order. */
export function answersUnder(record: VoiceRecord, codes: readonly string[]): VoiceAnswers {
  const answers: Record<string, VoiceAnswer> = {};
  for (const code of codes) {
    if (Object.hasOwn(record.data, code)) answers[code] = record.data[code] as VoiceAnswer;
  }
  return answers;
}

/**
 * The answers a brand voice record holds, by question code: each of its release's questions
 * answered, or, for a release this build does not hold, every field but the version.
 */
export function answersIn(record: VoiceRecord | undefined): VoiceAnswers {
  if (record === undefined) return {};
  const definition = questionnaireRelease(BRAND_VOICE_FORM, record.version)?.definition;
  const codes =
    definition === undefined
      ? Object.keys(record.data).filter((key) => key !== VOICE_VERSION_FIELD)
      : definition.questions.map((question) => question.code);
  return answersUnder(record, codes);
}

/**
 * A new record of one form's release for the client and its link, made under the client's lock.
 *
 * No index or constraint holds one record of a form per client, or per client and release: a
 * client rightly keeps one live link per release it answered on, so a unique live link per client
 * would refuse every upgrade, and the release is in the record's data, out of the link's reach.
 * What keeps one record per release is the client row's lock: every writer that calls this (the
 * first answer, the upgrade and the voice app copy) locks the client row `for update` and reads
 * the client's records after the lock wait, before it makes one. A new writer must do the same.
 */
export async function makeQuestionnaireRecord(
  tx: TenantQuery,
  of: QuestionnaireRecords,
  clientId: string,
  definition: VoiceDefinition,
): Promise<VoiceRecord> {
  await installQuestionnaireType(tx, of, definition);
  const [made] = await tx.query<{ readonly id: string; readonly revision: string }>(
    `insert into public.records (business_id, id, record_type_id, data)
     select $1, gen_random_uuid(), t.id, jsonb_build_object($3::text, $4::text)
       from public.record_types t
      where t.business_id = $1 and t.key = $2
     returning id::text as id, revision::text as revision`,
    [tx.businessId, of.key, VOICE_VERSION_FIELD, definition.version],
  );
  if (made === undefined)
    throw new Error(`makeQuestionnaireRecord: the ${of.form} type was not installed`);
  await tx.query(
    `insert into public.live_record_links (business_id, id, link_type, from_record_id, to_record_id)
     values ($1, gen_random_uuid(), $2, $3::uuid, $4::uuid)`,
    [tx.businessId, of.key, clientId, made.id],
  );
  return {
    recordId: made.id,
    data: { [VOICE_VERSION_FIELD]: definition.version },
    revision: Number(made.revision),
    version: definition.version,
  };
}

/** A new brand voice record of a release for the client, made under the client's lock. */
export const makeVoiceRecord = async (
  tx: TenantQuery,
  clientId: string,
  definition: VoiceDefinition,
): Promise<VoiceRecord> =>
  await makeQuestionnaireRecord(tx, BRAND_VOICE_RECORDS, clientId, definition);

/** Who made a change and under which operation. */
export interface VoiceChangeBy {
  readonly actorId: string;
  readonly operationId: string;
}

/** One changed answer's old and new value, by whom, under which operation, at which revision. */
export async function keepChange(
  tx: TenantQuery,
  record: VoiceRecord,
  code: string,
  value: unknown,
  revision: number,
  by: VoiceChangeBy,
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
      by.actorId,
      by.operationId,
    ],
  );
}

/**
 * Many changed answers' old and new values in one statement, each as `keepChange` keeps one: by
 * whom, under which operation, at which revision. The old value is the record's as it was read.
 */
export async function keepChanges(
  tx: TenantQuery,
  record: VoiceRecord,
  codes: readonly string[],
  values: Readonly<Record<string, unknown>>,
  revision: number,
  by: VoiceChangeBy,
): Promise<void> {
  if (codes.length === 0) return;
  // An answer held as nothing is left out, so its old value is no value rather than a json null.
  const before = Object.fromEntries(
    codes
      .filter((code) => Object.hasOwn(record.data, code) && record.data[code] !== null)
      .map((code) => [code, record.data[code]]),
  );
  await tx.query(
    `insert into public.record_field_changes
       (business_id, record_id, field_key, old_value, new_value, revision, actor_id, operation_id)
     select $1, $2::uuid, k.key, $3::text::jsonb -> k.key, $4::text::jsonb -> k.key, $6, $7, $8
       from unnest($5::text[]) as k (key)`,
    [
      tx.businessId,
      record.recordId,
      JSON.stringify(before),
      JSON.stringify(values),
      codes,
      revision,
      by.actorId,
      by.operationId,
    ],
  );
}
