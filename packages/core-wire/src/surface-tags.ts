// SPDX-License-Identifier: AGPL-3.0-only
//
// The tag rows (MP-4-11, CS-4.19 to CS-4.21; #2209), spread into
// `COMMAND_SURFACE` in `surface.ts` (kept apart for its line cap).

import type { CommandDeclaration } from './surface-declaration.ts';
import { declare, read, TASK_COLLECTION } from './surface-builders.ts';

const TAG_COLLECTION = 'tag';

export const TAG_SURFACE: readonly CommandDeclaration[] = [
  // Tags (MP-4-11, CS-4.19 to CS-4.21). A new tag is `tag:write` on the
  // business; adding and removing are `task:write` on the task named in
  // `recordId`; the vocabulary is `task:read` on the business, so a reader
  // held to one client's records is not shown the business's tags. The key
  // catalogue lets an agent hold these inside its delegation; the agent path
  // does not serve them yet, so they are `never` here until it does, as the
  // time commands are.
  declare('tag.create', 'write', {
    collection: TAG_COLLECTION,
    targetsExistingRecord: false,
    untargetedIdentifiers: [],
  }),
  // #2209: archiving a tag takes it out of every person's vocabulary, so it is
  // `tag:manage` on the business, a person's key: no agent holds a manage key.
  ...(['tag.archive', 'tag.unarchive'] as const).map((name) =>
    declare(name, 'manage', {
      collection: TAG_COLLECTION,
      targetsExistingRecord: false,
      untargetedIdentifiers: ['tagId'],
    }),
  ),
  ...(['task.add_tag', 'task.remove_tag'] as const).map((name) =>
    declare(name, 'write', {
      targetsExistingRecord: false,
      authorisedOn: 'record',
      untargetedIdentifiers: ['recordId', 'tagId'],
    }),
  ),
  read('tag.list', TASK_COLLECTION),
];
