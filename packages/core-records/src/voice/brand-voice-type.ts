// SPDX-License-Identifier: AGPL-3.0-only
//
// The `agency` preset's `brand_voice` record type (#2715, spec #2712), re-exported by
// `answers-store.ts`: one json field per question code of a questionnaire release and the
// questionnaire version, each with no slot and owned by `questionnaire.answer`, so
// `record.update` writes none of them. Migration `20261208235500_brand_voice_record` writes the
// v5 rows for the businesses that kept clients before it; a later release's fields are added
// when a client's first record of it is made (`voice-records.ts`).

import type { TenantQuery } from '../tenancy/database.ts';
import type { VoiceDefinition } from './definition.ts';
import {
  installQuestionnaireType,
  questionnaireFields,
  type QuestionnaireRecords,
} from './questionnaire-type.ts';
import { BRAND_VOICE_FORM, currentQuestionnaireRelease } from './releases.ts';

export { VOICE_ANSWER_OPERATION, VOICE_VERSION_FIELD } from './questionnaire-type.ts';

/** The brand voice records: their release registry form, type and link key, and type name. */
export const BRAND_VOICE_RECORDS: QuestionnaireRecords = {
  form: BRAND_VOICE_FORM,
  key: 'brand_voice',
  name: 'Brand voice',
};
/**
 * The field holding a copied client's voice app answers that have no question in the current
 * questionnaire. Only `questionnaire.import` writes it, so it reads and never changes.
 */
export const VOICE_UNMAPPED_FIELD = 'voice_app_unmapped';
export const VOICE_IMPORT_OPERATION = 'questionnaire.import';

/** One voice app answer with no question here: its old code, its question and the answer. */
export interface VoiceUnmapped {
  readonly code: string;
  readonly question: string;
  readonly answer: string;
}

/** The release a new client starts on, asked of the registry each time (`releases.ts`). */
export const currentVoice = (): VoiceDefinition =>
  currentQuestionnaireRelease(BRAND_VOICE_FORM).definition;

/** The type's fields for one release: the version, then one per question. */
export const brandVoiceFields = (
  definition: VoiceDefinition = currentVoice(),
): ReturnType<typeof questionnaireFields> => questionnaireFields(definition);

/**
 * The brand voice type and the fields of one release, written once per business. For v5 the rows
 * are the ones the migration writes; a later release adds the fields of its new question codes.
 */
export const installBrandVoiceType = async (
  tx: TenantQuery,
  definition: VoiceDefinition = currentVoice(),
): Promise<void> => {
  await installQuestionnaireType(tx, BRAND_VOICE_RECORDS, definition);
};
