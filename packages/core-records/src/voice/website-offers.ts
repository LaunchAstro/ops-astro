// SPDX-License-Identifier: AGPL-3.0-only
//
// The website form's prefill offers: a placeholder the next commit fills in.

import type { VoiceDefinition } from './definition.ts';
import type { VoiceAnswer, VoiceAnswers } from './rules.ts';
import type { WebsiteDefinition } from './website-definition.ts';

export interface WebsiteOffer {
  readonly code: string;
  readonly value: VoiceAnswer;
  readonly text: string;
  readonly from: readonly ('brand_voice' | 'website')[];
}

export function websiteOffers(
  _website: WebsiteDefinition,
  _voice: VoiceDefinition,
  _voiceAnswers: VoiceAnswers,
  _answers: VoiceAnswers,
  _submitted: VoiceAnswers,
): Readonly<Record<string, WebsiteOffer>> {
  return {};
}
