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

import { refuseCommand, type CommandRefusal } from '../register.ts';
import type { TenantQuery } from '../tenancy/database.ts';
import { writeRecordData } from '../records/data-write.ts';
import { VOICE_VERSION_FIELD } from './brand-voice-type.ts';
import { checkVoiceAnswer } from './check.ts';
import type { VoiceAnswer, VoiceAnswers } from './rules.ts';
import { currentQuestionnaireRelease, questionnaireRelease, releaseRank } from './releases.ts';
import { clientOf, keepChange, type VoiceChangeBy } from './voice-records.ts';
import { WEBSITE_ONBOARDING_FORM, type WebsiteDefinition } from './website-definition.ts';
import { WEBSITE_LINK, WEBSITE_TYPE_KEY, installWebsiteType } from './website-type.ts';

export * from './website-type.ts';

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
    'This client is archived, so its website onboarding answers read and do not change.',
    'Send client.unarchive to bring it back first.',
  ],
);

const refuseAnswer = (questionCode: string, reason: string): Refused =>
  refusing(refuseCommand('VOICE_ANSWER_REFUSED', [questionCode], [reason]));

interface WebsiteRecord {
  readonly recordId: string;
  readonly data: Readonly<Record<string, unknown>>;
  readonly revision: number;
  readonly version: string;
}

/** A record's standing: its release's rank, above them all for a release this build lacks. */
function rankOf(record: WebsiteRecord): number {
  const rank = releaseRank(WEBSITE_ONBOARDING_FORM, record.version);
  return rank === -1 ? Number.MAX_SAFE_INTEGER : rank;
}

/** The client's current website record through its links, or undefined before the first answer. */
async function websiteRecordOf(
  tx: TenantQuery,
  clientId: string,
): Promise<WebsiteRecord | undefined> {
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
      where l.business_id = $1 and l.link_type = $4 and l.from_record_id = $2::uuid
      order by l.created_at, l.id`,
    [tx.businessId, clientId, WEBSITE_TYPE_KEY, WEBSITE_LINK],
  );
  const records = rows.map((row) => ({
    recordId: row.id,
    data: row.data,
    revision: Number(row.revision),
    version: typeof row.data[VOICE_VERSION_FIELD] === 'string' ? row.data[VOICE_VERSION_FIELD] : '',
  }));
  return records.toSorted((one, other) => rankOf(other) - rankOf(one))[0];
}

/** The release a client's website answers are on: theirs, or the current one before any. */
function releaseOf(record: WebsiteRecord | undefined): WebsiteDefinition | undefined {
  const release =
    record === undefined
      ? currentQuestionnaireRelease(WEBSITE_ONBOARDING_FORM)
      : questionnaireRelease(WEBSITE_ONBOARDING_FORM, record.version);
  return release?.definition as WebsiteDefinition | undefined;
}

/** The answers a record holds, by question code of its release; none for a release not held. */
function heldAnswers(record: WebsiteRecord | undefined): VoiceAnswers {
  const definition = releaseOf(record);
  if (record === undefined || definition === undefined) return {};
  const answers: Record<string, VoiceAnswer> = {};
  for (const { code } of definition.questions)
    if (Object.hasOwn(record.data, code)) answers[code] = record.data[code] as VoiceAnswer;
  return answers;
}

/** A new website record of a release for the client and its link, made under the client's lock. */
export async function makeWebsiteRecord(
  tx: TenantQuery,
  clientId: string,
  definition: WebsiteDefinition,
): Promise<WebsiteRecord> {
  await installWebsiteType(tx, definition);
  const [made] = await tx.query<{ readonly id: string; readonly revision: string }>(
    `insert into public.records (business_id, id, record_type_id, data)
     select $1, gen_random_uuid(), t.id, jsonb_build_object($3::text, $4::text)
       from public.record_types t
      where t.business_id = $1 and t.key = $2
     returning id::text as id, revision::text as revision`,
    [tx.businessId, WEBSITE_TYPE_KEY, VOICE_VERSION_FIELD, definition.version],
  );
  if (made === undefined) throw new Error('makeWebsiteRecord: the website type was not installed');
  await tx.query(
    `insert into public.live_record_links (business_id, id, link_type, from_record_id, to_record_id)
     values ($1, gen_random_uuid(), $2, $3::uuid, $4::uuid)`,
    [tx.businessId, WEBSITE_LINK, clientId, made.id],
  );
  return {
    recordId: made.id,
    data: { [VOICE_VERSION_FIELD]: definition.version },
    revision: Number(made.revision),
    version: definition.version,
  };
}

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
  if (client === undefined) return refusing(NOT_FOUND);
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
  if (written === undefined) return refusing(NOT_FOUND);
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
