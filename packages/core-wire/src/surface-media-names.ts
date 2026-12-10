// SPDX-License-Identifier: AGPL-3.0-only
//
// The media upload commands' names (U89, #2123), part of `CommandName` through
// `surface-section-names.ts`. In a file that imports nothing, as `surface-review-names.ts` is.

/**
 * A person starts an upload of a review render, asks for the next signed part URLs, completes it
 * into a revision of the task's media review, or abandons it.
 */
export type MediaCommandName =
  | 'media.store_read_back'
  | 'media.upload_start'
  | 'media.upload_parts'
  | 'media.upload_complete'
  | 'media.upload_abandon';
