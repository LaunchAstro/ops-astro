// SPDX-License-Identifier: AGPL-3.0-only
//
// What a reader marks read outside a conversation (#4055): entries of their own
// inbox, and a task's messages they were shown. Self-scoped as `inbox.seen` is,
// so no grant is asked and no agent reaches either; staff only, the handler's
// own filter; not audited, as a chat's marker is not. And the tasks where a
// message waits for them (#4058), which that marker takes away.

import { declare, read } from './surface-builders.ts';
import type { CommandDeclaration } from './surface-declaration.ts';

export const READ_MARK_SURFACE: readonly CommandDeclaration[] = [
  declare('inbox.mark_read', 'write', {
    collection: 'preference',
    targetsExistingRecord: false,
    authorisedOn: 'self',
    untargetedIdentifiers: [],
    audited: false,
  }),
  declare('task.mark_read', 'write', {
    collection: 'preference',
    targetsExistingRecord: false,
    authorisedOn: 'self',
    untargetedIdentifiers: ['recordId'],
    audited: false,
  }),
  read('task.unread', 'inbox', { authorisedOn: 'self' }),
];
