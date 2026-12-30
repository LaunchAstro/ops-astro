// SPDX-License-Identifier: AGPL-3.0-only
//
// The section reads' answers, re-exported by `index.ts` through one line
// (moved whole for that file's line cap, #2642).

// What the review reads answer (C35, #2011).
export type { ReviewCaptureView, ReviewPictureResult, ReviewReadResult } from './views-review.ts';
// What changed at each width (C35, #2105), and the Reviews page's list (#2157).
export type { ReviewListResult, WidthDifference } from './views-review.ts';
export type { DeleteRequestView } from './views-delete-request.ts';
export type { TaskBinResult, TaskBinRow } from './views-bin.ts';
export type { DocsPageResult, DocsTreeResult } from './views-docs.ts';
export type * from './time-reads.ts';
export type * from './views-client-board.ts';
// The messages a form outside the app sent about a client (#3342).
export type * from './views-enquiries.ts';
// Forms made in the app and shown on a website (#4204).
export type * from './views-forms.ts';
// One client's record (#2642).
export type * from './views-client-record.ts';
// One client's onboarding (#4199).
export type * from './views-onboarding.ts';
export type * from './views-website.ts';
export type * from './views-questionnaire-handoff.ts';
export type * from './views-questionnaire-pack.ts';
// Settings ▸ Access's agent credentials (#1837).
export type * from './views-credentials.ts';
// The tasks where a message waits for the reader (#4058).
export type * from './views-task-unread.ts';
