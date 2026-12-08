// SPDX-License-Identifier: AGPL-3.0-only
// Stub for the red run: the website bank loads as a plain voice bank, with no website marks.
import bank from './website-onboarding-v1.json' with { type: 'json' };
import {
  loadVoiceDefinition,
  type VoiceDefinition,
  type VoiceQuestion,
  type VoiceSection,
} from './definition.ts';

export interface WebsiteQuestion extends VoiceQuestion {
  readonly required: boolean;
  readonly linkHosts: readonly string[];
  readonly linkTitle: string;
  readonly fallbackFor: string | null;
}
export interface WebsitePrefill {
  readonly to: string;
  readonly toPart: string | null;
  readonly mode: string;
  readonly transform: string;
  readonly from: readonly {
    readonly instrument: string;
    readonly sourceId: string;
    readonly part: string | null;
  }[];
  readonly map: Readonly<Record<string, string>> | null;
  readonly column: string | null;
}
export interface WebsiteDefinition extends VoiceDefinition {
  readonly voiceVersion: string;
  readonly questions: readonly WebsiteQuestion[];
  readonly sections: readonly (VoiceSection & { readonly id: string; readonly minutes: number })[];
  readonly prefill: readonly WebsitePrefill[];
}
export const WEBSITE_V1_SOURCE_COMMIT = '';
export function loadWebsiteDefinition(content: unknown): WebsiteDefinition {
  const version = (content as { version: string }).version;
  const base = loadVoiceDefinition({ bank: content, display: { version, overrides: {} } });
  // No website marks: none required, no links, no fallbacks, no minutes.
  const none = { required: false, linkHosts: [], linkTitle: '', fallbackFor: null };
  return {
    version: base.version,
    voiceVersion: '',
    questions: base.questions.map((q): WebsiteQuestion => Object.assign({}, q, none)),
    sections: base.sections.map((s) => Object.assign({}, s, { id: '', minutes: 0 })),
    prefill: [],
  };
}
export const WEBSITE_V1: WebsiteDefinition = loadWebsiteDefinition(bank);
