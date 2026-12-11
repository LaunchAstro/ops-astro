// SPDX-License-Identifier: AGPL-3.0-only
//
// The website screen's read contract and the handoff download, keyed by released question codes.

import type { VoiceAnswers } from '../../../../../packages/core-records/src/voice/rules.ts';
import type { WebsiteQuestionnaireGetResult } from '../../../../../packages/core-wire/src/index.ts';

export type WebsiteOffer = WebsiteQuestionnaireGetResult['questionnaire']['offers'][string];
export interface WebsiteData {
  readonly clientId: string;
  readonly version: string;
  readonly archived: boolean;
  readonly answers: VoiceAnswers;
  readonly offers: Readonly<Record<string, WebsiteOffer>>;
  readonly submissions: readonly { readonly submittedAt: string }[];
}
export function websiteExport(version: string, savedAt: string, answers: VoiceAnswers) {
  return { instrument: 'website' as const, version, saved_at: savedAt, answers };
}
