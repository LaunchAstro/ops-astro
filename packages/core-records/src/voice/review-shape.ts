// SPDX-License-Identifier: AGPL-3.0-only
//
// What a client's review of its voice pack holds (#2740): a verdict and a note for each sample,
// and overall feedback in three fields. Pure, so the server and the web read one shape.

export const VOICE_VERDICTS = ['sounds_like_us', 'close', 'not_us'] as const;
export type VoiceVerdict = (typeof VOICE_VERDICTS)[number];

/** How many refined rounds a client may ask for on one questionnaire release. */
export const VOICE_REFINEMENTS = 3;

/** The longest note or feedback field, in characters. */
export const VOICE_REVIEW_TEXT_LIMIT = 5000;

export const VOICE_FEEDBACK_FIELDS = ['whatWorks', 'whatToChange', 'otherNotes'] as const;
export type VoiceFeedbackText = Readonly<Record<(typeof VOICE_FEEDBACK_FIELDS)[number], string>>;

export interface VoiceSampleReview {
  readonly sampleId: string;
  /** Null for a note saved without a verdict: it is kept and does not count. */
  readonly verdict: VoiceVerdict | null;
  readonly note: string;
  /** What the next save of this sample names; 0 is sent for one never saved. */
  readonly revision: number;
}

export interface VoiceReview {
  readonly samples: readonly VoiceSampleReview[];
  /** Null until any is saved. */
  readonly feedback: (VoiceFeedbackText & { readonly revision: number }) | null;
}

export const isVoiceVerdict = (value: unknown): value is VoiceVerdict =>
  VOICE_VERDICTS.some((verdict) => verdict === value);

/** Text a review may hold: within its length, no null character, no half of a pair. */
export const isReviewText = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length <= VOICE_REVIEW_TEXT_LIMIT &&
  !value.includes('\u0000') &&
  !/[\uD800-\uDFFF]/u.test(value);
