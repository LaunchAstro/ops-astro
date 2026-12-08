// SPDX-License-Identifier: AGPL-3.0-only
// Stub for the red run: no website rule yet.
import type { WebsiteDefinition } from './website-definition.ts';
import type { VoiceAnswer, VoiceAnswers } from './rules.ts';

type Progress = { sections: { section: string; answered: number; total: number }[] };
export const websiteHostAllowed = (_host: string, _hosts: readonly string[]): boolean => false;
export const websiteLinkValid = (_value: unknown, _hosts: readonly string[]): boolean => false;
export const websiteAnswered = (_answer: VoiceAnswer | undefined): boolean => false;
export const websiteQuestionShows = (
  _d: WebsiteDefinition,
  _a: VoiceAnswers,
  _code: string,
): boolean => false;
export const websiteLinkSatisfied = (
  _d: WebsiteDefinition,
  _a: VoiceAnswers,
  _code: string,
): boolean => false;
export const websiteProgress = (_d: WebsiteDefinition, _a: VoiceAnswers) => ({
  sections: [] as Progress['sections'],
  answered: 0,
  total: 0,
});
export const websiteReadiness = (_d: WebsiteDefinition, _a: VoiceAnswers) => ({
  answered: 0,
  total: 0,
  required: 0,
  remaining: 0,
  ready: false,
  missingLinks: [] as string[],
});
