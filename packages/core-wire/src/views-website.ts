// SPDX-License-Identifier: AGPL-3.0-only
//
// `questionnaire.get`'s answer for the `website_onboarding` form: one client's website onboarding
// questionnaire as it stands, in the brand voice answer's shapes, with the prefill offers drawn
// from that client's own brand voice and earlier website answers.

import type {
  RecordFieldChangeView,
  VoiceAnswerView,
  VoiceProgressView,
  VoiceSubmissionView,
} from './views-client-record.ts';

/** One prefill offer ("Use this"): the value `questionnaire.answer` would take as it stands. */
export interface WebsiteOfferView {
  readonly code: string;
  /** Null when nothing can be filled: the offer only shows entries as written in `text`. */
  readonly value: VoiceAnswerView | null;
  /** What the offer reads as, an entry that could not be split shown as written. */
  readonly text: string;
  readonly from: readonly ('brand_voice' | 'website')[];
}

export interface WebsiteQuestionnaireGetResult {
  readonly ok: true;
  readonly questionnaire: {
    readonly clientId: string;
    readonly form: 'website_onboarding';
    readonly version: string;
    readonly archived: boolean;
    /** The website record, or null before the first website answer. */
    readonly recordId: string | null;
    readonly answers: Readonly<Record<string, VoiceAnswerView>>;
    /** The question codes that show now, in the definition's order; a hidden answer is kept. */
    readonly shows: readonly string[];
    readonly followups: readonly string[];
    /**
     * Answered of shown, per section and overall; `required` counts the shown required
     * questions, all of which a submit needs, and `missingLinks` the required links unmet.
     */
    readonly progress: VoiceProgressView & { readonly missingLinks: readonly string[] };
    /** The client's website submissions, newest first; none is ever copied from the voice app. */
    readonly submissions: readonly Omit<VoiceSubmissionView, 'copiedFrom' | 'copiedAt'>[];
    readonly history?: Readonly<Record<string, readonly RecordFieldChangeView[]>>;
    /** By question code: never for a question answered now or in the latest submission. */
    readonly offers: Readonly<Record<string, WebsiteOfferView>>;
  };
}
