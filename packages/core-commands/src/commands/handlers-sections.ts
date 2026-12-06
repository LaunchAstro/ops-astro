// SPDX-License-Identifier: AGPL-3.0-only
//
// The section blocks spread into `handlers.ts`'s table, which is at its line cap: the review
// workspace's (C35, C57) and Docs' (#2493), each in its own file, and a side-chat thread's
// archive (#2209 C), the owner's alone.

import type { Handler } from './handler-types.ts';
import { REVIEW_HANDLERS } from './handlers-review.ts';
import { DOCS_HANDLERS } from './handlers-docs.ts';
import { archiveConversation, unarchiveConversation } from './conversation-archive.ts';

const CONVERSATION_ARCHIVE_HANDLERS: {
  readonly [K in 'conversation.archive' | 'conversation.unarchive']: Handler<K>;
} = {
  'conversation.archive': archiveConversation,
  'conversation.unarchive': unarchiveConversation,
};

export const SECTION_HANDLERS: typeof REVIEW_HANDLERS &
  typeof DOCS_HANDLERS &
  typeof CONVERSATION_ARCHIVE_HANDLERS = {
  ...REVIEW_HANDLERS,
  ...DOCS_HANDLERS,
  ...CONVERSATION_ARCHIVE_HANDLERS,
};
