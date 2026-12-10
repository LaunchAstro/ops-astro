// SPDX-License-Identifier: AGPL-3.0-only
//
// The section blocks spread into `handlers.ts`'s table, which is at its line cap: the review
// workspace's (C35, C57), the media uploads' (#2123) and Docs' (#2493), each in its own file,
// and a side-chat thread's archive (#2209 C), the owner's alone.

import { storeReadBack } from './media-store-readback.ts';
import { mediaDeadline } from './media-deadline.ts';
import type { Handler } from './handler-types.ts';
import { REVIEW_HANDLERS } from './handlers-review.ts';
import { DOCS_HANDLERS } from './handlers-docs.ts';
import { archiveConversation, unarchiveConversation } from './conversation-archive.ts';
import { abandonUpload, completeUpload, startUpload, uploadParts } from './media-commands.ts';

/** The media uploads' (#2123). */
const MEDIA_HANDLERS: {
  readonly [
    K in
      | 'media.store_read_back'
      | 'media.upload_start'
      | 'media.upload_parts'
      | 'media.upload_complete'
      | 'media.upload_abandon'
  ]: Handler<K>;
} = {
  'media.store_read_back': mediaDeadline(storeReadBack),
  'media.upload_start': mediaDeadline(startUpload),
  'media.upload_parts': mediaDeadline(uploadParts),
  'media.upload_complete': mediaDeadline(completeUpload),
  'media.upload_abandon': mediaDeadline(abandonUpload),
};

const CONVERSATION_ARCHIVE_HANDLERS: {
  readonly [K in 'conversation.archive' | 'conversation.unarchive']: Handler<K>;
} = {
  'conversation.archive': archiveConversation,
  'conversation.unarchive': unarchiveConversation,
};

export const SECTION_HANDLERS: typeof REVIEW_HANDLERS &
  typeof MEDIA_HANDLERS &
  typeof DOCS_HANDLERS &
  typeof CONVERSATION_ARCHIVE_HANDLERS = {
  ...REVIEW_HANDLERS,
  ...MEDIA_HANDLERS,
  ...DOCS_HANDLERS,
  ...CONVERSATION_ARCHIVE_HANDLERS,
};
