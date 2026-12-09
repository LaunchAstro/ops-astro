// SPDX-License-Identifier: AGPL-3.0-only
//
// A client's brand voice answers on the client's record (#2715, spec #2712). The answers live
// in a record of the `agency` preset's `brand_voice` type, one field per question code of the
// release they were given on (value json, owned by `questionnaire.answer`) and that release's
// version, joined to the client's record by a `brand_voice` link: one record per release, the
// latest the client's current one (`voice-records.ts`). Metadata rows only (ADR 0030): the type, its
// fields and the link are rows of the records engine's existing tables, so nothing here
// changes the field store, link conformance or `record.update`.
//
// A business gets the type with its first answer (`brand-voice-type.ts`), as a service type
// comes with the first service; migration `20261208235500_brand_voice_record` writes the same
// rows for the businesses installed before it. Every write locks the client row first, `for
// update`, as `client.archive` and `record.update` lock it, so two first answers on one client
// make one record and one link, and an archive and an answer never cross. A new client answers
// the current release (`releases.ts`); a client with answers answers the release they are on,
// until a teammate moves them (`upgrade-store.ts`). The answer is checked against that
// release's definition with the client's other answers (`check.ts`), and each
// changed field's old and new value is kept in `record_field_changes`, by whom and when.
//
// Not exported from `voice/index.ts`, which is pure for the web. Who may reach which client is
// asked by the caller first; here another business's client, a task and nothing are NOT_FOUND.

import { refuseCommand, type CommandRefusal } from '../register.ts';
import type { TenantQuery } from '../tenancy/database.ts';
import { writeRecordData } from '../records/data-write.ts';
import { checkVoiceAnswer } from './check.ts';
import type { VoiceAnswers } from './rules.ts';
import { BRAND_VOICE_FORM, currentQuestionnaireRelease, questionnaireRelease } from './releases.ts';
import {
  answersIn,
  clientOf,
  keepChange,
  makeVoiceRecord,
  voiceRecordOf,
  voiceRecordsOf,
  type VoiceRecord,
} from './voice-records.ts';
import { VOICE_UNMAPPED_FIELD, type VoiceUnmapped } from './brand-voice-type.ts';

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

/**
 * One answer saved on the client's brand voice record: the client locked, the answer checked
 * against the release the client is on (the current one before their first answer), the record
 * and its link made on the first answer, and the
 * old and new value kept when it changed. Last write wins per question.
 */
export async function saveVoiceAnswer(
  tx: TenantQuery,
  save: VoiceAnswerSave,
): Promise<VoiceAnswerSaved> {
  const client = await clientOf(tx, save.clientId, true);
  if (client === undefined) return refusing(NOT_FOUND);
  if (client.archived) return refusing(ARCHIVED);
  const code = typeof save.questionCode === 'string' ? save.questionCode : '';
  // Read under the client's lock: an upgrade that committed while this waited has moved the
  // client to its later release, and an answer naming the earlier one is refused whole.
  const held = await voiceRecordOf(tx, save.clientId);
  const release =
    held === undefined
      ? currentQuestionnaireRelease(BRAND_VOICE_FORM)
      : questionnaireRelease(BRAND_VOICE_FORM, held.version);
  if (release === undefined || save.version !== release.version) {
    const on = release?.version ?? held?.version ?? '';
    return refuseAnswer(code, `${code}: answer the questionnaire this client is on, ${on}`);
  }
  const { definition } = release;
  const checked = checkVoiceAnswer(definition, answersIn(held), code, save.value);
  if (!checked.ok) return refuseAnswer(checked.questionCode, checked.reason);
  const record = held ?? (await makeVoiceRecord(tx, save.clientId, definition));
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

/** A client's answers on one earlier release. */
export interface VoiceEarlierRead {
  readonly version: string;
  readonly recordId: string;
  readonly answers: VoiceAnswers;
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
  /**
   * The client's answers on releases before its current one, latest first, none before an
   * upgrade: read in the one statement the current record is, so an upgrade committing meanwhile
   * shows wholly or not at all.
   */
  readonly earlier: readonly VoiceEarlierRead[];
  /** The voice app answers copied with no question here, read only; empty for none. */
  readonly unmapped: readonly VoiceUnmapped[];
}

/**
 * The voice app answers copied with no question here, from whichever of the client's records the
 * copy wrote them on (an upgrade leaves them on the earlier record); empty for none.
 */
function unmappedIn(records: readonly VoiceRecord[]): readonly VoiceUnmapped[] {
  const holding = records.find((record) => Array.isArray(record.data[VOICE_UNMAPPED_FIELD]));
  return holding === undefined ? [] : (holding.data[VOICE_UNMAPPED_FIELD] as VoiceUnmapped[]);
}

/**
 * A client's brand voice answers as held, or undefined for no client of this business. With
 * `lock`, read under the client row's lock, `for update`, as every answer writes under it, so a
 * submit's snapshot (`submissions-store.ts`, #2716) holds no answer half-saved.
 */
export async function readVoiceAnswers(
  tx: TenantQuery,
  clientId: string,
  { lock = false }: { readonly lock?: boolean } = {},
): Promise<VoiceAnswersRead | undefined> {
  const client = await clientOf(tx, clientId, lock);
  if (client === undefined) return undefined;
  const [held, ...before] = await voiceRecordsOf(tx, clientId);
  return {
    clientId,
    archived: client.archived,
    version: held?.version ?? currentQuestionnaireRelease(BRAND_VOICE_FORM).version,
    recordId: held?.recordId ?? null,
    revision: held?.revision ?? null,
    answers: answersIn(held),
    earlier: before.map((record) => ({
      version: record.version,
      recordId: record.recordId,
      answers: answersIn(record),
    })),
    unmapped: unmappedIn(held === undefined ? [] : [held, ...before]),
  };
}

/** The client's brand voice record id, for the client record read; null before the first answer. */
export async function brandVoiceRecordId(
  tx: TenantQuery,
  clientId: string,
): Promise<string | null> {
  return (await voiceRecordOf(tx, clientId))?.recordId ?? null;
}
