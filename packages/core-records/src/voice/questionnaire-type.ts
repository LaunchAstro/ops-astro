// SPDX-License-Identifier: AGPL-3.0-only
//
// The record type a client questionnaire keeps its answers in, built the same way for each form
// (`brand-voice-type.ts`, `website-type.ts`): one json field per question code of a release and
// the questionnaire version, each with no slot and owned by `questionnaire.answer`, so
// `record.update` writes none of them. Two forms never share a type, a link or a field.

import type { TenantQuery } from '../tenancy/database.ts';
import type { VoiceDefinition } from './definition.ts';

/** The field holding the questionnaire version the answers were given against. */
export const VOICE_VERSION_FIELD = 'questionnaire_version';
/** The command that owns every field of the type. */
export const VOICE_ANSWER_OPERATION = 'questionnaire.answer';

/** What sets one form's records apart from the other's. */
export interface QuestionnaireRecords {
  /** The form's name in the release registry (`releases.ts`). */
  readonly form: string;
  /** The key of its record type, and of the link from a client's record to one of its records. */
  readonly key: string;
  /** The record type's name. */
  readonly name: string;
}

/** The type's fields: the version, then one per question, each with its label. */
export function questionnaireFields(
  definition: VoiceDefinition,
): readonly { readonly key: string; readonly label: string }[] {
  return [
    { key: VOICE_VERSION_FIELD, label: 'Questionnaire version' },
    ...definition.questions.map((question) => ({ key: question.code, label: question.prompt })),
  ];
}

/**
 * The preset's type for a form and the fields of one release, written once per business: a
 * business that has them already, or makes them at the same moment, changes nothing (a second
 * writer waits on the type's key, then finds it). The fields go in by key, so two releases
 * first installed at once take their keys in one order and never deadlock.
 */
export async function installQuestionnaireType(
  tx: TenantQuery,
  { key, name }: QuestionnaireRecords,
  definition: VoiceDefinition,
): Promise<void> {
  await tx.query(
    `insert into public.record_types (business_id, id, key, name, origin, retention_class)
     values ($1, gen_random_uuid(), $2, $3, 'preset', 'work')
     on conflict (business_id, key) do nothing`,
    [tx.businessId, key, name],
  );
  const fields = questionnaireFields(definition);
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
      key,
      fields.map((field) => field.key),
      fields.map((field) => field.label),
      VOICE_VERSION_FIELD,
      VOICE_ANSWER_OPERATION,
    ],
  );
}
