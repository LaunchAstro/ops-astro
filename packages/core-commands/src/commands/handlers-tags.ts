// SPDX-License-Identifier: AGPL-3.0-only
//
// The tag writes (MP-4-11, #2209), spread into `handlers.ts`'s table, which is
// at its line cap.

import type { Handler } from './handler-types.ts';
import {
  addTagToTask,
  archiveTagNamed,
  createTagNamed,
  removeTagFromTask,
  unarchiveTagNamed,
} from './tasks-tags.ts';

export const TAG_HANDLERS: {
  readonly [
    K in 'tag.create' | 'tag.archive' | 'tag.unarchive' | 'task.add_tag' | 'task.remove_tag'
  ]: Handler<K>;
} = {
  // MP-4-11. The envelope asked `tag:write` of the business for a new tag and
  // `task:write` of the task for adding and removing.
  'tag.create': (tx, context, request) => createTagNamed(tx, context, request.name),
  'task.add_tag': (tx, context, request) =>
    addTagToTask(tx, context, request.recordId, request.tagId),
  'task.remove_tag': (tx, context, request) =>
    removeTagFromTask(tx, context, request.recordId, request.tagId),
  // #2209. The envelope asked `tag:manage` of the business.
  'tag.archive': (tx, context, request) => archiveTagNamed(tx, context, request.tagId),
  'tag.unarchive': (tx, context, request) => unarchiveTagNamed(tx, context, request.tagId),
};
