// SPDX-License-Identifier: AGPL-3.0-only
//
// The `agency` preset's `brand_voice` record type (#2715, spec #2712), re-exported by
// `answers-store.ts`: one json field per question code of a questionnaire release and the
// questionnaire version, each with no slot and owned by `questionnaire.answer`, so
// `record.update` writes none of them. Migration `20261208235500_brand_voice_record` writes the
// v5 rows for the businesses that kept clients before it; a later release's fields are added
// when a client's first record of it is made (`voice-records.ts`).

import type { TenantQuery } from '../tenancy/database.ts';
import { VOICE_V5, type VoiceDefinition } from './definition.ts';

export const BRAND_VOICE_TYPE_KEY = 'brand_voice';
/** The link type from a client's record to its one brand voice record. */
export const BRAND_VOICE_LINK = 'brand_voice';
/** The field holding the questionnaire version the answers were given against. */
export const VOICE_VERSION_FIELD = 'questionnaire_version';
/** The command that owns every field of the type. */
export const VOICE_ANSWER_OPERATION = 'questionnaire.answer';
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

/** The release this build ships as current; the registry (`releases.ts`) says which is current. */
export const CURRENT_VOICE: VoiceDefinition = VOICE_V5;

/** The type's fields: the version, then one per question, each with its label. */
export function brandVoiceFields(
  definition: VoiceDefinition = CURRENT_VOICE,
): readonly { readonly key: string; readonly label: string }[] {
  return [
    { key: VOICE_VERSION_FIELD, label: 'Questionnaire version' },
    ...definition.questions.map((question) => ({ key: question.code, label: question.prompt })),
  ];
}

/**
 * The preset's brand voice type and the fields of one release, written once per business: a
 * business that has them already, or makes them at the same moment, changes nothing (a second
 * writer waits on the type's key, then finds it). The fields go in by key, so two releases
 * first installed at once take their keys in one order and never deadlock. For v5 the rows are the ones the migration
 * writes; a later release adds the fields of its new question codes.
 */
export async function installBrandVoiceType(
  tx: TenantQuery,
  definition: VoiceDefinition = CURRENT_VOICE,
): Promise<void> {
  await tx.query(
    `insert into public.record_types (business_id, id, key, name, origin, retention_class)
     values ($1, gen_random_uuid(), $2, 'Brand voice', 'preset', 'work')
     on conflict (business_id, key) do nothing`,
    [tx.businessId, BRAND_VOICE_TYPE_KEY],
  );
  const fields = brandVoiceFields(definition);
  await tx.query(
    `insert into public.field_defs
       (business_id, id, record_type_id, key, label, value_type, slot, write_mode,
        owning_operation, escalating_operation, visibility_class, searchable,
        unique_value, origin)
     select t.business_id, gen_random_uuid(), t.id, f.key, f.label,
            case when f.key = $5 then 'text' else 'json' end, null, 'operation',
            array[$6]::text[], null, 'internal', false, false, 'preset'
       from public.record_types t
       cross join unnest($3::text[], $4::text[]) as f (key, label)
      where t.business_id = $1 and t.key = $2
      order by f.key
     on conflict (business_id, record_type_id, key) do nothing`,
    [
      tx.businessId,
      BRAND_VOICE_TYPE_KEY,
      fields.map((field) => field.key),
      fields.map((field) => field.label),
      VOICE_VERSION_FIELD,
      VOICE_ANSWER_OPERATION,
    ],
  );
}
