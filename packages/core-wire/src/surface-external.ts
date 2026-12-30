// SPDX-License-Identifier: AGPL-3.0-only
//
// The writes an external party (R4) may reach, re-exported by `surface.ts`
// (moved whole to keep it under its line cap).

import type { CommandName } from './command-names.ts';

/**
 * The writes an external party (R4) may reach: a comment, only in the client audience; signing
 * out, which writes only the record that this person's session ended (C23); opening their
 * own inbox item; and their own preference rows, which every signed-in person writes
 * (`preference:write`, CAPABILITY-SLICES.md; ORCH50's ruling); and a brand voice answer on their
 * own client, their submit, their reference uploads and notes and their review of their voice pack, under the
 * `questionnaire:write` a client login holds there (#2715, #2716, #2735, #2740,
 * #4209). `commands/prepare.ts` refuses
 * every other write to a person without a membership, and `session.capabilities` and
 * discovery read this same list.
 */
export const EXTERNAL_WRITES: readonly CommandName[] = [
  'task.comment',
  'session.end',
  'inbox.seen',
  'preference.save',
  'preference.dismiss_tip',
  'questionnaire.answer',
  'questionnaire.submit',
  'reference.upload_start',
  'reference.upload_parts',
  'reference.upload_complete',
  'reference.annotate',
  'reference.remove',
  'client.set_ai_permission',
  'voice_review.verdict',
  'voice_review.feedback',
  'voice_review.request_refinement',
  'voice_review.finish',
];

/** Whether a person of this standing may send this write: the envelope and discovery ask it. */
export const admitsSelfWrite = (member: boolean, command: CommandName): boolean =>
  member || EXTERNAL_WRITES.includes(command);
