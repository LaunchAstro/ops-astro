// SPDX-License-Identifier: AGPL-3.0-only
//
// The website screen's read contract and the handoff download, keyed by released question codes.

import type {
  VoiceAnswer,
  VoiceAnswers,
} from '../../../../../packages/core-records/src/voice/rules.ts';

export interface WebsiteOffer {
  readonly code: string;
  readonly value: VoiceAnswer;
  readonly text: string;
  readonly from: readonly ('brand_voice' | 'website')[];
}
export interface WebsiteData {
  readonly clientId: string;
  readonly version: string;
  readonly archived: boolean;
  readonly answers: VoiceAnswers;
  readonly offers: Readonly<Record<string, WebsiteOffer>>;
  readonly submissions: readonly { readonly submittedAt: string }[];
}
export function websiteExport(_version: string, _savedAt: string, _answers: VoiceAnswers): unknown {
  return {};
}
