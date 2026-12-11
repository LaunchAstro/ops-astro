// SPDX-License-Identifier: AGPL-3.0-only
//
// Copy a client's roadmap answers, consent receipts and website section under the client-row
// lock shared by answer, submit and archive. Validate every section before any write.
// Roadmap answers fill only unanswered questions; consent revisions copy once and remain
// history, never AI permission. Website drafts and snapshots use website-import.ts.
// Dry runs return counts without product writes. Source data and the export stay untouched.

import { refuseCommand, type CommandRefusal } from '../register.ts';
import {
  prepareWebsiteImport,
  writeWebsiteImport,
  type WebsiteImportCounts,
} from './website-import.ts';
import type { TenantQuery } from '../tenancy/database.ts';
import { writeRecordData } from '../records/data-write.ts';
import { checkVoiceAnswer } from './check.ts';
import type { VoiceDefinition, VoiceQuestion } from './definition.ts';
import { BRAND_VOICE_FORM, currentQuestionnaireRelease, questionnaireRelease } from './releases.ts';
import { hasVoiceAnswer, type VoiceAnswer } from './rules.ts';
import {
  answersIn,
  clientOf,
  keepChange,
  makeVoiceRecord,
  voiceRecordOf,
  type VoiceRecord,
} from './voice-records.ts';

type Refused = { readonly ok: false; readonly refusal: CommandRefusal };
const refusing = (refusal: CommandRefusal): Refused => ({ ok: false, refusal });

/** The brand voice questionnaire's section the standalone Scaling Roadmap was folded into. */
export const ROADMAP_SECTION = 'Scaling Roadmap';

/** The standalone Scaling Roadmap's one release in the voice app. */
export const ROADMAP_VERSION = 'roadmap-2026-10-13-v1';

const NOT_FOUND = refuseCommand(
  'NOT_FOUND',
  ['clientId'],
  ['No client of this business has that id.'],
);

const ARCHIVED = refuseCommand(
  'CLIENT_ARCHIVED',
  ['clientId'],
  [
    'This client is archived, so nothing is copied onto it.',
    'Send client.unarchive to bring it back first, then copy its sections again.',
  ],
);

// A source id naming no roadmap question is the file's own text, so the refusal names the field.
const UNKNOWN_SOURCE = refuseCommand(
  'VOICE_ANSWER_REFUSED',
  ['roadmap'],
  [
    `A roadmap answer is keyed by a source id that is not a ${ROADMAP_SECTION} question here.`,
    'Key each roadmap answer by its question’s source id, such as roadmap-attract-search.',
  ],
);

/** One consent receipt as the voice app recorded it, its voice account left behind. */
export interface VoiceConsentReceipt {
  /** The receipt's revision in the voice app: its identity there. */
  readonly revision: number;
  readonly noticeVersion: string;
  readonly termsAgreed: boolean;
  readonly privacyAcknowledged: boolean;
  /** The AI choice made in the voice app: history only, never the client's permission here. */
  readonly allowExternalAi: boolean;
  readonly acceptedAt: string;
  readonly recordedAt: string;
  readonly privacyVersion: string;
  readonly privacySourceUrl: string;
  readonly privacySourceSha256: string;
  readonly termsSourceUrl: string;
  readonly termsPolicyId: string;
  readonly termsSnapshotSha256: string;
}

/** A copied consent receipt as `questionnaire.get` reads it back. */
export interface VoiceConsentRead extends VoiceConsentReceipt {
  readonly copiedFrom: 'voice_app';
  readonly copiedAt: string;
}

export interface VoiceSectionsImport {
  readonly clientId: string;
  /** The roadmap's answers keyed by question source id; undefined when the call has none. */
  readonly roadmap: Readonly<Record<string, unknown>> | undefined;
  readonly consents: readonly VoiceConsentReceipt[];
  readonly website?: unknown;
  /**
   * A dry run's question codes that the same space's brand voice answers fill, which the apply
   * writes first: counted as the client's answers, so the dry run counts what the apply does.
   */
  readonly answeredFirst: ReadonlySet<string>;
  readonly apply: boolean;
  readonly actorId: string;
  readonly operationId: string;
}

export type VoiceSectionsImported =
  | {
      readonly ok: true;
      /** The brand voice record the roadmap answers were written on; null when none were. */
      readonly recordId: string | null;
      readonly revision: number | null;
      /** Roadmap answers copied, and those kept because the client has an answer there. */
      readonly roadmap: { readonly copied: number; readonly kept: number };
      /** Consent receipts copied, and those an earlier copy already holds. */
      readonly consents: { readonly copied: number; readonly already: number };
      readonly website?: WebsiteImportCounts;
    }
  | Refused;

/** The client's release: the one its brand voice record is on, else the current one. */
function definitionFor(version: string | undefined): VoiceDefinition | undefined {
  if (version === undefined) return currentQuestionnaireRelease(BRAND_VOICE_FORM).definition;
  return questionnaireRelease(BRAND_VOICE_FORM, version)?.definition;
}

/** The roadmap section's questions of a release, by source id. */
function roadmapQuestions(definition: VoiceDefinition): ReadonlyMap<string, VoiceQuestion> {
  return new Map(
    definition.questions
      .filter((question) => question.section === ROADMAP_SECTION)
      .map((question) => [question.sourceId, question]),
  );
}

/**
 * The roadmap answers to write, keyed by question code, each checked against the release with
 * the client's other answers; those the client already has, or that a dry run's brand voice
 * answers fill first, are counted as kept. Or the first refusal.
 */
function roadmapToWrite(
  definition: VoiceDefinition,
  held: Readonly<Record<string, VoiceAnswer>>,
  roadmap: Readonly<Record<string, unknown>>,
  answeredFirst: ReadonlySet<string>,
):
  | { readonly ok: true; readonly write: Record<string, VoiceAnswer>; readonly kept: number }
  | Refused {
  const questions = roadmapQuestions(definition);
  const write: Record<string, VoiceAnswer> = {};
  let kept = 0;
  for (const [sourceId, value] of Object.entries(roadmap)) {
    const question = questions.get(sourceId);
    if (question === undefined) return refusing(UNKNOWN_SOURCE);
    if (hasVoiceAnswer(held[question.code]) || answeredFirst.has(question.code)) {
      kept += 1;
      continue;
    }
    const check = checkVoiceAnswer(definition, { ...held, ...write }, question.code, value);
    if (!check.ok) {
      return refusing(refuseCommand('VOICE_ANSWER_REFUSED', [check.questionCode], [check.reason]));
    }
    if (hasVoiceAnswer(check.value)) write[question.code] = check.value;
  }
  return { ok: true, write, kept };
}

/** The revisions of the client's receipts an earlier copy holds. */
async function copiedRevisions(tx: TenantQuery, clientId: string): Promise<ReadonlySet<number>> {
  const rows = await tx.query<{ readonly revision: string }>(
    `select voice_revision::text as revision
       from public.client_voice_consents
      where business_id = $1 and client_id = $2::uuid`,
    [tx.businessId, clientId],
  );
  return new Set(rows.map((row) => Number(row.revision)));
}

/** Each receipt not yet held, inserted; a receipt another copy inserted meanwhile is skipped. */
async function insertReceipts(
  tx: TenantQuery,
  copy: VoiceSectionsImport,
  receipts: readonly VoiceConsentReceipt[],
): Promise<number> {
  if (receipts.length === 0) return 0;
  const inserted = await tx.query(
    `insert into public.client_voice_consents
       (business_id, client_id, voice_revision, notice_version, terms_agreed,
        privacy_acknowledged, allow_external_ai, accepted_at, recorded_at, privacy_version,
        privacy_source_url, privacy_source_sha256, terms_source_url, terms_policy_id,
        terms_snapshot_sha256, copied_by_actor_id, operation_id)
     select $1, $2::uuid, r.revision, r."noticeVersion", r."termsAgreed",
            r."privacyAcknowledged", r."allowExternalAi", r."acceptedAt", r."recordedAt",
            r."privacyVersion", r."privacySourceUrl", r."privacySourceSha256",
            r."termsSourceUrl", r."termsPolicyId", r."termsSnapshotSha256", $4, $5
       from jsonb_to_recordset($3::text::jsonb) as r (
              revision bigint, "noticeVersion" text, "termsAgreed" boolean,
              "privacyAcknowledged" boolean, "allowExternalAi" boolean,
              "acceptedAt" timestamptz, "recordedAt" timestamptz, "privacyVersion" text,
              "privacySourceUrl" text, "privacySourceSha256" text, "termsSourceUrl" text,
              "termsPolicyId" text, "termsSnapshotSha256" text)
     on conflict (business_id, client_id, voice_revision) do nothing
     returning 1`,
    [tx.businessId, copy.clientId, JSON.stringify(receipts), copy.actorId, copy.operationId],
  );
  return inserted.length;
}

/** Write the checked roadmap answers and their field history in this transaction. */
async function writeRoadmap(
  tx: TenantQuery,
  copy: VoiceSectionsImport,
  held: VoiceRecord | undefined,
  definition: VoiceDefinition,
  write: Readonly<Record<string, VoiceAnswer>>,
): Promise<{ readonly recordId: string; readonly revision: number }> {
  const record = held ?? (await makeVoiceRecord(tx, copy.clientId, definition));
  const written = await writeRecordData(tx, record.recordId, 'data = data || $3::text::jsonb', [
    JSON.stringify(write),
  ]);
  if (written === undefined) throw new Error('importVoiceSections: the record was not written');
  for (const code of written.changed) {
    // oxlint-disable-next-line no-await-in-loop -- one change row per answer, in one transaction
    await keepChange(tx, record, code, write[code], written.revision, copy);
  }
  return { recordId: record.recordId, revision: written.revision };
}

/** One client's roadmap answers and consent receipts copied, or checked only without `apply`. */
export async function importVoiceSections(
  tx: TenantQuery,
  copy: VoiceSectionsImport,
): Promise<VoiceSectionsImported> {
  const client = await clientOf(tx, copy.clientId, true);
  if (client === undefined) return refusing(NOT_FOUND);
  if (client.archived) return refusing(ARCHIVED);
  const held = await voiceRecordOf(tx, copy.clientId);
  const definition = definitionFor(held?.version);
  let write: Record<string, VoiceAnswer> = {};
  let kept = 0;
  if (copy.roadmap !== undefined) {
    // A record of a release this build does not hold: its roadmap questions are not known here.
    if (definition === undefined) return refusing(UNKNOWN_SOURCE);
    const planned = roadmapToWrite(definition, answersIn(held), copy.roadmap, copy.answeredFirst);
    if (!planned.ok) return planned;
    ({ write, kept } = planned);
  }
  const website = await prepareWebsiteImport(tx, copy.clientId, copy.website);
  if (!website.ok) return website;
  const holding = await copiedRevisions(tx, copy.clientId);
  const fresh = copy.consents.filter((receipt) => !holding.has(receipt.revision));
  const codes = Object.keys(write);
  const counts = {
    roadmap: { copied: codes.length, kept },
    consents: { copied: fresh.length, already: copy.consents.length - fresh.length },
    ...(website.plan === null ? {} : { website: website.plan.counts }),
  };
  if (!copy.apply) return { ok: true, recordId: null, revision: null, ...counts };

  const websiteRecord =
    website.plan === null
      ? { recordId: null, revision: null }
      : await writeWebsiteImport(tx, website.plan, copy);
  const copiedReceipts = await insertReceipts(tx, copy, fresh);
  const consents = {
    copied: copiedReceipts,
    already: copy.consents.length - copiedReceipts,
  };
  if (codes.length === 0 || definition === undefined) {
    return { ok: true, ...websiteRecord, ...counts, consents };
  }
  const copiedRoadmap = await writeRoadmap(tx, copy, held, definition, write);
  return { ok: true, ...copiedRoadmap, ...counts, consents };
}

/** The client's copied consent receipts, latest revision first; empty for none. */
export async function listVoiceConsents(
  tx: TenantQuery,
  clientId: string,
): Promise<readonly VoiceConsentRead[]> {
  return await tx.query<VoiceConsentRead>(
    `select voice_revision::int as revision, notice_version as "noticeVersion",
            terms_agreed as "termsAgreed", privacy_acknowledged as "privacyAcknowledged",
            allow_external_ai as "allowExternalAi",
            to_char(accepted_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as "acceptedAt",
            to_char(recorded_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as "recordedAt",
            privacy_version as "privacyVersion", privacy_source_url as "privacySourceUrl",
            privacy_source_sha256 as "privacySourceSha256", terms_source_url as "termsSourceUrl",
            terms_policy_id as "termsPolicyId", terms_snapshot_sha256 as "termsSnapshotSha256",
            'voice_app' as "copiedFrom",
            to_char(copied_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as "copiedAt"
       from public.client_voice_consents
      where business_id = $1 and client_id = $2::uuid
      order by voice_revision desc`,
    [tx.businessId, clientId],
  );
}
