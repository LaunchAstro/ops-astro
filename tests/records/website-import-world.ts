// SPDX-License-Identifier: AGPL-3.0-only

import { WEBSITE_V1 } from '../../packages/core-records/src/voice/index.ts';
import type { Answer } from '../acceptance/world.ts';
import { as, harness } from '../authority/c32-clients-world.ts';
import { said, type Said } from './brand-voice-world.ts';
import { space, type ExportSpace } from './brand-voice-import-world.ts';

export const WEBSITE = 'website_onboarding';
export const PHONE: string =
  WEBSITE_V1.questions.find((q) => q.sourceId === 'w-facts-phone')?.code ?? '';
export const COPIED_AT = '2026-12-01T03:04:05.123456Z';

export interface WebsiteSection {
  readonly version: string;
  readonly answers: Readonly<Record<string, Said>>;
  readonly submission: {
    readonly submittedAt: string;
    readonly answers: Readonly<Record<string, Said>>;
  };
}

/** Made-up draft and submitted answers deliberately differ. */
export const websiteSection = (marker = 'Made-up website'): WebsiteSection => ({
  version: WEBSITE_V1.version,
  answers: { [PHONE]: said('Made-up draft phone', '', `${marker} draft`) },
  submission: {
    submittedAt: COPIED_AT,
    answers: { [PHONE]: said('Made-up submitted phone', '', `${marker} submitted`) },
  },
});

export const websiteSpace = (
  clientId: string,
  marker?: string,
): ExportSpace & { readonly website: WebsiteSection } => ({
  ...space(clientId, 'Made-up', { answers: {}, unmapped: [], submittedAt: null }),
  website: websiteSection(marker),
});

export const websiteGet = async (
  clientId: string,
  token: string = harness.world.ada.token,
  key: 'alpha' | 'bravo' = 'alpha',
): Promise<Answer> =>
  await as('/questionnaire/get', { clientId, form: WEBSITE, snapshots: true }, token, key);

export const questionnaireOf = (read: Answer): Record<string, unknown> =>
  read.body['questionnaire'] as Record<string, unknown>;

export const websiteCounts = async (
  clientId: string,
): Promise<{ records: number; submissions: number } | undefined> => {
  const [row] = await harness.world.db.admin.execute<{ records: number; submissions: number }>(
    `select
       (select count(*)::int from public.record_links
         where from_record_id = $1 and link_type = 'website_onboarding') as records,
       (select count(*)::int from public.questionnaire_submissions
         where client_id = $1) as submissions`,
    [clientId],
  );
  return row;
};
