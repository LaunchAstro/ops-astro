// SPDX-License-Identifier: AGPL-3.0-only

import type { Handlers } from './handler-types.ts';
import type { ReviewRequest } from './review-requests.ts';
import type { MediaRequest } from './media-requests.ts';
import type { DocsRequest } from './docs-requests.ts';
import type { FormRequest } from './enquiry-form-requests.ts';
import { storeReadBack } from './media-store-readback.ts';
import { mediaDeadline } from './media-deadline.ts';
import { refusePersonRunReview } from './review-run-verdict.ts';
import { askReviewCapture, openReview } from './review-commands.ts';
import { claimCaptureAsPerson, landCaptureAsPerson } from './review-captures.ts';
import { carryPinsAsPerson } from './review-carry.ts';
import { pinComment } from './review-pin.ts';
import { decideChange, proposeChange } from './review-change.ts';
import { makeChangeTaskAsPerson } from './review-change-task.ts';
import { decideReview, recordAstraReview } from './review-decide.ts';
import { fileDocsFolder, fileDocsPage, reviseDocsPage } from './docs.ts';
import { moveFolder, renameFolder } from './docs-folders.ts';
import { closeForm, makeForm, publishDraft, reopenForm, saveDraft } from './enquiry-forms.ts';
import { archiveConversation, unarchiveConversation } from './conversation-archive.ts';
import { abandonUpload, completeUpload, startUpload, uploadParts } from './media-commands.ts';

export const SECTION_HANDLERS: Handlers<
  | ReviewRequest['command']
  | MediaRequest['command']
  | DocsRequest['command']
  | FormRequest['command']
  | 'conversation.archive'
  | 'conversation.unarchive'
> = {
  'review.open': openReview,
  'review.capture': askReviewCapture,
  'review.capture_claim': claimCaptureAsPerson,
  'review.capture_land': landCaptureAsPerson,
  'review.carry_pins': carryPinsAsPerson,
  'review.pin_comment': pinComment,
  'review.propose_change': proposeChange,
  'review.decide_change': decideChange,
  'review.make_change_task': makeChangeTaskAsPerson,
  'review.decide': decideReview,
  'review.record_astra_review': recordAstraReview,
  'review.record_run_review': refusePersonRunReview,

  'media.store_read_back': mediaDeadline(storeReadBack),
  'media.upload_start': mediaDeadline(startUpload),
  'media.upload_parts': mediaDeadline(uploadParts),
  'media.upload_complete': mediaDeadline(completeUpload),
  'media.upload_abandon': mediaDeadline(abandonUpload),

  'docs.create_folder': fileDocsFolder,
  'docs.create_page': fileDocsPage,
  'docs.update_page': reviseDocsPage,
  'docs.rename_folder': renameFolder,
  'docs.move_folder': moveFolder,

  'form.create': makeForm,
  'form.save_draft': saveDraft,
  'form.publish': publishDraft,
  'form.close': closeForm,
  'form.reopen': reopenForm,

  'conversation.archive': archiveConversation,
  'conversation.unarchive': unarchiveConversation,
};
