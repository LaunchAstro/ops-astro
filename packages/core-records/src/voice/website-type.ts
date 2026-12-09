// SPDX-License-Identifier: AGPL-3.0-only
//
// The `agency` preset's `website_onboarding` record type, re-exported by `website-store.ts`: one
// json field per question code of a website release and the questionnaire version, each with no
// slot and owned by `questionnaire.answer`, so `record.update` writes none of them. Migration
// `20261209221726_website_onboarding_record` writes the v1 rows for the businesses that kept
// clients before it; any other business gets the same rows with its first website answer. The
// brand voice type (`brand-voice-type.ts`) is built the same way; the two never share a field.

import type { TenantQuery } from '../tenancy/database.ts';
import { VOICE_ANSWER_OPERATION, VOICE_VERSION_FIELD } from './brand-voice-type.ts';
import { WEBSITE_V1, type WebsiteDefinition } from './website-definition.ts';

export const WEBSITE_TYPE_KEY = 'website_onboarding';
/** The link type from a client's record to its website onboarding record. */
export const WEBSITE_LINK = 'website_onboarding';

/** The type's fields: the version, then one per question, each with its label. */
export function websiteFields(
  definition: WebsiteDefinition = WEBSITE_V1,
): readonly { readonly key: string; readonly label: string }[] {
  return [
    { key: VOICE_VERSION_FIELD, label: 'Questionnaire version' },
    ...definition.questions.map((question) => ({ key: question.code, label: question.prompt })),
  ];
}

/**
 * The preset's website onboarding type and the fields of one release, written once per
 * business: a business that has them already, or makes them at the same moment, changes nothing
 * (a second writer waits on the type's key, then finds it). The fields go in by key, so two
 * releases first installed at once take their keys in one order.
 */
export async function installWebsiteType(
  tx: TenantQuery,
  definition: WebsiteDefinition = WEBSITE_V1,
): Promise<void> {
  await tx.query(
    `insert into public.record_types (business_id, id, key, name, origin, retention_class)
     values ($1, gen_random_uuid(), $2, 'Website onboarding', 'preset', 'work')
     on conflict (business_id, key) do nothing`,
    [tx.businessId, WEBSITE_TYPE_KEY],
  );
  const fields = websiteFields(definition);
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
      WEBSITE_TYPE_KEY,
      fields.map((field) => field.key),
      fields.map((field) => field.label),
      VOICE_VERSION_FIELD,
      VOICE_ANSWER_OPERATION,
    ],
  );
}
