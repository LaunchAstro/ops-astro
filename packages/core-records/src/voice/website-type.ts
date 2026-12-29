// SPDX-License-Identifier: AGPL-3.0-only
//
// The `agency` preset's `website_onboarding` record type, re-exported by `website-store.ts`: one
// json field per question code of a website release and the questionnaire version, each with no
// slot and owned by `questionnaire.answer`, so `record.update` writes none of them. Migration
// `20261210035940_website_onboarding_record` writes the v1 rows for the businesses that kept
// clients before it; any other business gets the same rows with its first website answer. The
// brand voice type (`brand-voice-type.ts`) is built the same way; the two never share a field.

import type { TenantQuery } from '../tenancy/database.ts';
import {
  installQuestionnaireType,
  questionnaireFields,
  type QuestionnaireRecords,
} from './questionnaire-type.ts';
import {
  WEBSITE_ONBOARDING_FORM,
  WEBSITE_V1,
  type WebsiteDefinition,
} from './website-definition.ts';

/** The website records: their release registry form, type and link key, and type name. */
export const WEBSITE_RECORDS: QuestionnaireRecords = {
  form: WEBSITE_ONBOARDING_FORM,
  key: 'website_onboarding',
  name: 'Website onboarding',
};

/** The type's fields for one release: the version, then one per question. */
export const websiteFields = (
  definition: WebsiteDefinition = WEBSITE_V1,
): ReturnType<typeof questionnaireFields> => questionnaireFields(definition);

/** The website onboarding type and the fields of one release, written once per business. */
export const installWebsiteType = async (
  tx: TenantQuery,
  definition: WebsiteDefinition = WEBSITE_V1,
): Promise<void> => {
  await installQuestionnaireType(tx, WEBSITE_RECORDS, definition);
};
