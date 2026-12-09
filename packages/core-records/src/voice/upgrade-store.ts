// SPDX-License-Identifier: AGPL-3.0-only
//
// A client's brand voice answers moved to a later questionnaire release, and the answers they
// gave on earlier ones. An upgrade locks the client row first, `for update`, the lock every
// answer and submit take before they write (`answers-store.ts`, `submissions-store.ts`), then
// reads the client's current record under it: an answer saved meanwhile is wholly before the
// upgrade and carried, or wholly after it, where one naming the earlier release is refused.
//
// The release is looked up in the registry (`releases.ts`); one that is not released is
// refused by name, as is one the client's answers cannot move to (the same release, an earlier
// one, or one no mapping leads to from theirs) and a client with no answers yet, whose first
// answer starts on the current release. Otherwise the answers are carried
// (`carryVoiceAnswers`): a new brand voice record of the later release is made and linked to
// the client with the release's fields, the carried answers are written to it in one statement,
// and each carried answer's change is kept, by whom and under which operation. The earlier
// record is not touched: it stays linked, with its answers and their history, and reads only,
// since answers go to the client's latest release (`voice-records.ts`). Submissions are not
// touched either. Who may reach which client is asked by the caller first; here another
// business's client and an id naming nothing are NOT_FOUND.

import { refuseCommand, type CommandRefusal } from '../register.ts';
import type { TenantQuery } from '../tenancy/database.ts';
import { writeRecordData } from '../records/data-write.ts';
import type { VoiceAnswers } from './rules.ts';
import {
  BRAND_VOICE_FORM,
  carryVoiceAnswers,
  currentQuestionnaireRelease,
  questionnaireRelease,
} from './releases.ts';
import {
  answersIn,
  clientOf,
  keepChange,
  makeVoiceRecord,
  voiceRecordOf,
  voiceRecordsOf,
  type VoiceChangeBy,
  type VoiceRecord,
} from './voice-records.ts';

const NOT_FOUND = refuseCommand(
  'NOT_FOUND',
  ['clientId'],
  ['No client of this business has that id.'],
);

const ARCHIVED = refuseCommand(
  'CLIENT_ARCHIVED',
  ['clientId'],
  [
    'This client is archived, so its brand voice answers read and do not move.',
    'Send client.unarchive to bring it back first.',
  ],
);

const refusing = (refusal: CommandRefusal) => ({ ok: false, refusal }) as const;

const unknown = (version: string): CommandRefusal =>
  refuseCommand(
    'VOICE_VERSION_UNKNOWN',
    ['toVersion'],
    [`No questionnaire release is ${version}.`, 'Send toVersion as a released version.'],
  );

const cannotMove = (reason: string): CommandRefusal =>
  refuseCommand('VOICE_UPGRADE_REFUSED', ['toVersion'], [reason]);

export interface VoiceUpgrade {
  readonly clientId: string;
  readonly toVersion: string;
  readonly actorId: string;
  readonly operationId: string;
}

export type VoiceUpgraded =
  | {
      readonly ok: true;
      /** The new brand voice record, of the later release. */
      readonly recordId: string;
      readonly revision: number;
      readonly fromVersion: string;
      readonly toVersion: string;
      /** How many answers moved, and how many earlier answers start unanswered. */
      readonly carried: number;
      readonly notCarried: number;
    }
  | { readonly ok: false; readonly refusal: CommandRefusal };

/** The carried answers written to the new record in one statement, each change kept. */
async function writeCarried(
  tx: TenantQuery,
  record: VoiceRecord,
  answers: VoiceAnswers,
  by: VoiceChangeBy,
): Promise<number> {
  const codes = Object.keys(answers);
  if (codes.length === 0) return record.revision;
  const written = await writeRecordData(tx, record.recordId, 'data = data || $3::text::jsonb', [
    JSON.stringify(answers),
  ]);
  if (written === undefined) throw new Error('upgradeVoiceAnswers: the new record was not written');
  for (const code of codes) {
    // oxlint-disable-next-line no-await-in-loop -- one history row after another, in order
    await keepChange(tx, record, code, answers[code], written.revision, by);
  }
  return written.revision;
}

/**
 * The client's answers moved to the later release `toVersion`: the client locked, the release
 * checked, the unchanged answers carried onto a new record of it, the earlier record kept.
 */
export async function upgradeVoiceAnswers(
  tx: TenantQuery,
  upgrade: VoiceUpgrade,
): Promise<VoiceUpgraded> {
  const client = await clientOf(tx, upgrade.clientId, true);
  if (client === undefined) return refusing(NOT_FOUND);
  if (client.archived) return refusing(ARCHIVED);
  const target = questionnaireRelease(BRAND_VOICE_FORM, upgrade.toVersion);
  if (target === undefined) return refusing(unknown(upgrade.toVersion));
  const held = await voiceRecordOf(tx, upgrade.clientId);
  if (held === undefined) {
    const current = currentQuestionnaireRelease(BRAND_VOICE_FORM).version;
    return refusing(
      cannotMove(`This client has no answers yet; their first answer starts on ${current}.`),
    );
  }
  const carry = carryVoiceAnswers(BRAND_VOICE_FORM, held.version, target.version, answersIn(held));
  if (!carry.ok) {
    return refusing(
      cannotMove(
        carry.reason === 'not-newer'
          ? `This client is on ${held.version}, and ${target.version} is not a later release.`
          : `No release mapping leads from ${held.version}, the release this client is on, to ${target.version}.`,
      ),
    );
  }
  const record = await makeVoiceRecord(tx, upgrade.clientId, target.definition);
  const revision = await writeCarried(tx, record, carry.answers, upgrade);
  return {
    ok: true,
    recordId: record.recordId,
    revision,
    fromVersion: held.version,
    toVersion: target.version,
    carried: carry.carried.length,
    notCarried: carry.notCarried.length,
  };
}

/** A client's answers on one earlier release. */
export interface VoiceEarlierRead {
  readonly version: string;
  readonly recordId: string;
  readonly answers: VoiceAnswers;
}

/** The client's answers on releases before its current one, latest first; none before an upgrade. */
export async function readEarlierVoiceAnswers(
  tx: TenantQuery,
  clientId: string,
): Promise<readonly VoiceEarlierRead[]> {
  const [, ...earlier] = await voiceRecordsOf(tx, clientId);
  return earlier.map((record) => ({
    version: record.version,
    recordId: record.recordId,
    answers: answersIn(record),
  }));
}
