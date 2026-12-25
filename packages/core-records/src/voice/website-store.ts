// SPDX-License-Identifier: AGPL-3.0-only
//
// A client's website onboarding answers on the client's record, beside their brand voice
// answers and kept the same way (`answers-store.ts`, `submissions-store.ts`): a record of the
// `agency` preset's `website_onboarding` type (`website-type.ts`), one field per question code of
// the release the answers were given on and that release's version, joined to the client's
// record by a `website_onboarding` link, made with the first website answer. Metadata rows only
// (ADR 0030): nothing here changes the field store, link conformance or `record.update`.
//
// Every write locks the client row first, `for update`, the lock every brand voice answer,
// submit, upgrade and archive takes, so two first answers make one record and one link, a submit
// snapshots an answer whole or not at all, and an archive and a write never cross. An answer is
// checked against its release with the client's other website answers (`check.ts`); each changed
// field's old and new value is kept in `record_field_changes`. Submits, the submissions and the
// prefill offers are `website-submissions.ts`'s.
//
// Not exported from `voice/index.ts`, which is pure for the web. Who may reach which client is
// asked by the caller first; here another business's client, a task and nothing are NOT_FOUND.

import { refuseCommand } from '../register.ts';
import { CLIENT_NOT_FOUND, refusing, type Refused } from './store-refusals.ts';
import type { TenantQuery } from '../tenancy/database.ts';
import { writeRecordData } from '../records/data-write.ts';
import { checkVoiceAnswer } from './check.ts';
import type { VoiceAnswers } from './rules.ts';
import { currentQuestionnaireRelease, questionnaireRelease } from './releases.ts';
import {
  answersUnder,
  clientOf,
  keepChange,
  makeQuestionnaireRecord,
  questionnaireRecordsOf,
  type VoiceChangeBy,
  type VoiceRecord,
} from './voice-records.ts';
import { WEBSITE_ONBOARDING_FORM, type WebsiteDefinition } from './website-definition.ts';
import { WEBSITE_RECORDS } from './website-type.ts';

export * from './website-type.ts';

const ARCHIVED = refuseCommand(
  'CLIENT_ARCHIVED',
  ['clientId'],
  [
    'This client is archived, so its website onboarding answers read and do not change.',
    'Send client.unarchive to bring it back first.',
  ],
);

const refuseAnswer = (questionCode: string, reason: string): Refused =>
  refusing(refuseCommand('VOICE_ANSWER_REFUSED', [questionCode], [reason]));

/** The client's current website record through its links, or undefined before the first answer. */
const websiteRecordOf = async (
  tx: TenantQuery,
  clientId: string,
): Promise<VoiceRecord | undefined> =>
  (await questionnaireRecordsOf(tx, WEBSITE_RECORDS, clientId))[0];

/** The release a client's website answers are on: theirs, or the current one before any. */
function releaseOf(record: VoiceRecord | undefined): WebsiteDefinition | undefined {
  const release =
    record === undefined
      ? currentQuestionnaireRelease(WEBSITE_ONBOARDING_FORM)
      : questionnaireRelease(WEBSITE_ONBOARDING_FORM, record.version);
  return release?.definition as WebsiteDefinition | undefined;
}

/** The answers a record holds, by question code of its release; none for a release not held. */
function heldAnswers(record: VoiceRecord | undefined): VoiceAnswers {
  const definition = releaseOf(record);
  if (record === undefined || definition === undefined) return {};
  return answersUnder(
    record,
    definition.questions.map((question) => question.code),
  );
}

/** A new website record of a release for the client and its link, made under the client's lock. */
export const makeWebsiteRecord = async (
  tx: TenantQuery,
  clientId: string,
  definition: WebsiteDefinition,
): Promise<VoiceRecord> => await makeQuestionnaireRecord(tx, WEBSITE_RECORDS, clientId, definition);

export interface WebsiteAnswerSave extends VoiceChangeBy {
  readonly clientId: string;
  readonly version: unknown;
  readonly questionCode: unknown;
  readonly value: unknown;
}

export type WebsiteAnswerSaved =
  | {
      readonly ok: true;
      readonly recordId: string;
      readonly revision: number;
      /** The release the answer was given on. */
      readonly version: string;
      readonly questionCode: string;
      /** False when the value sent is the one already held. */
      readonly changed: boolean;
    }
  | Refused;

/**
 * One website answer saved on the client's website record: the client locked, the answer
 * checked against the release the client is on, the record and its link made on the first
 * answer, and the old and new value kept when it changed. Last write wins per question.
 */
export async function saveWebsiteAnswer(
  tx: TenantQuery,
  save: WebsiteAnswerSave,
): Promise<WebsiteAnswerSaved> {
  const client = await clientOf(tx, save.clientId, true);
  if (client === undefined) return refusing(CLIENT_NOT_FOUND);
  if (client.archived) return refusing(ARCHIVED);
  const code = typeof save.questionCode === 'string' ? save.questionCode : '';
  const held = await websiteRecordOf(tx, save.clientId);
  const definition = releaseOf(held);
  if (definition === undefined || save.version !== definition.version) {
    const on = definition?.version ?? held?.version ?? '';
    return refuseAnswer(code, `${code}: answer the website questionnaire this client is on, ${on}`);
  }
  const checked = checkVoiceAnswer(definition, heldAnswers(held), code, save.value);
  if (!checked.ok) return refuseAnswer(checked.questionCode, checked.reason);
  const record = held ?? (await makeWebsiteRecord(tx, save.clientId, definition));
  const written = await writeRecordData(tx, record.recordId, 'data = data || $3::text::jsonb', [
    JSON.stringify({ [code]: checked.value }),
  ]);
  if (written === undefined) return refusing(CLIENT_NOT_FOUND);
  const changed = written.changed.includes(code);
  if (changed) await keepChange(tx, record, code, checked.value, written.revision, save);
  return {
    ok: true,
    recordId: record.recordId,
    revision: written.revision,
    version: definition.version,
    questionCode: code,
    changed,
  };
}

export interface WebsiteAnswersRead {
  readonly clientId: string;
  readonly archived: boolean;
  readonly version: string;
  /** The website record, or null before the client's first website answer. */
  readonly recordId: string | null;
  readonly revision: number | null;
  readonly answers: VoiceAnswers;
}

/**
 * A client's website answers as held, or undefined for no client of this business. With
 * `lock`, read under the client row's lock, as every website answer writes under it.
 */
export async function readWebsiteAnswers(
  tx: TenantQuery,
  clientId: string,
  { lock = false }: { readonly lock?: boolean } = {},
): Promise<WebsiteAnswersRead | undefined> {
  const client = await clientOf(tx, clientId, lock);
  if (client === undefined) return undefined;
  const held = await websiteRecordOf(tx, clientId);
  return {
    clientId,
    archived: client.archived,
    version: held?.version ?? currentQuestionnaireRelease(WEBSITE_ONBOARDING_FORM).version,
    recordId: held?.recordId ?? null,
    revision: held?.revision ?? null,
    answers: heldAnswers(held),
  };
}
