// SPDX-License-Identifier: AGPL-3.0-only

import type { VoiceQuestion } from './definition.ts';

export interface WebsiteQuestion extends VoiceQuestion {
  /** Must be met, when shown, before the form can be submitted. */
  readonly required: boolean;
  /** Where the answer feeds the build, as the voice app's handoff reads it. */
  readonly feeds: readonly string[];
  /** A link question's hosts: an entry starting with "." matches that domain and its subdomains. */
  readonly linkHosts: readonly string[];
  readonly linkTitle: string;
  /** The source_id of the link question this one stands in for, or null. */
  readonly fallbackFor: string | null;
  /** The repeatable-fields columns that hold a sentence. */
  readonly longFields: readonly string[];
  /** Each option's key, in option order, or its text where it has none (the voice app's optionKey). */
  readonly optionKeys: readonly string[];
}
