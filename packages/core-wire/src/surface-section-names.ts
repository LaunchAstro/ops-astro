// SPDX-License-Identifier: AGPL-3.0-only
//
// The section commands' names, part of `CommandName` (`command-names.ts`, at its line cap): the
// review workspace's (C35, C57), the media uploads' (#2123), Docs' (#2493), a side-chat
// thread's archive (#2209 C) and Settings ▸ Access's credential list (#1837).
// Type-only.

import type { ReviewCommandName } from './surface-review-names.ts';
import type { DocsCommandName } from './surface-docs-names.ts';
import type { MediaCommandName } from './surface-media-names.ts';

/** #2209 C: a side-chat thread off the tab row and back, its owner's alone. */
export type ConversationArchiveCommandName = 'conversation.archive' | 'conversation.unarchive';

/** #1837: Settings ▸ Access lists a person's own agent credentials, or everyone's for a manager. */
export type CredentialListCommandName = 'credential.list';

export type SectionCommandName =
  | ReviewCommandName
  | MediaCommandName
  | DocsCommandName
  | ConversationArchiveCommandName
  | CredentialListCommandName;
