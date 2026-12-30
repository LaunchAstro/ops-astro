// SPDX-License-Identifier: AGPL-3.0-only
//
// Well-formed reviews of no real voice pack (#2740): what a probe sends beside a client's id.

const NO_PACK = '00000000-0000-4000-8000-00000000000b';

export const REVIEW_PROBES = {
  'voice_review.verdict': {
    packId: NO_PACK as string,
    sampleId: 'website-page-1',
    verdict: 'close',
    note: '',
    expectedRevision: 0,
  },
  'voice_review.feedback': {
    packId: NO_PACK as string,
    whatWorks: '',
    whatToChange: '',
    otherNotes: '',
    expectedRevision: 0,
  },
  'voice_review.request_refinement': { packId: NO_PACK as string },
  'voice_review.finish': { packId: NO_PACK as string },
} as const;

/** The team's finish of no real pack (#4209). */
export const MARK_READY_PROBE = { packId: NO_PACK as string } as const;

export type ReviewName = keyof typeof REVIEW_PROBES;

export const isReviewName = (name: string): name is ReviewName =>
  Object.hasOwn(REVIEW_PROBES, name);
