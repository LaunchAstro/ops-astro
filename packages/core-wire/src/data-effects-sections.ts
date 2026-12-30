// SPDX-License-Identifier: AGPL-3.0-only
//
// S0-5: the section blocks spread into `COMMAND_EFFECTS` (`data-effects.ts`, at its line cap): the
// review workspace's (C35, C57), the media uploads' (#2123) and Docs' (#2493), each in its own file, and a side-chat
// thread's archive (#2209 C), written like the tab row's other writes.

import { REVIEW_EFFECTS } from './data-effects-review.ts';
import { MEDIA_EFFECTS } from './data-effects-media.ts';
import { DOCS_EFFECTS } from './data-effects-docs.ts';
import { FORM_EFFECTS } from './surface-forms.ts';
import { client, writing, type DataEffects } from './data-effects-types.ts';
import type { ConversationArchiveCommandName } from './surface-section-names.ts';

const CONVERSATION_ARCHIVE_EFFECTS: {
  readonly [Name in ConversationArchiveCommandName]: DataEffects;
} = {
  'conversation.archive': writing(client('conversations')),
  'conversation.unarchive': writing(client('conversations')),
};

export const SECTION_EFFECTS: typeof REVIEW_EFFECTS &
  typeof MEDIA_EFFECTS &
  typeof DOCS_EFFECTS &
  typeof FORM_EFFECTS &
  typeof CONVERSATION_ARCHIVE_EFFECTS = {
  ...REVIEW_EFFECTS,
  ...MEDIA_EFFECTS,
  ...DOCS_EFFECTS,
  ...FORM_EFFECTS,
  ...CONVERSATION_ARCHIVE_EFFECTS,
};
