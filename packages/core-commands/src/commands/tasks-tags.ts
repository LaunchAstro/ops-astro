// SPDX-License-Identifier: AGPL-3.0-only
//
// Tags (MP-4-11, CS-4.20, CS-4.21; #2209): the tag commands over the tag
// store (`core-records/src/tasks/tags.ts`).
//
// - `tag.create`: the envelope has asked `tag:write` of the business. A name
//   the business already has, in any case, is `UNIQUE_VALUE_TAKEN`.
// - `task.add_tag` and `task.remove_tag`: the envelope has asked `task:write`
//   of the task the body names, and asks it again once the task's row is
//   held (`heldThenAskedAgain`). A tag that is not in this business's
//   vocabulary is `NOT_FOUND` on `tagId`, the answer a tag that does not exist
//   gets, so a refusal never says whether another business has it. Both answer
//   with the task, so the audit event's subject is the task: a tag on it, or
//   one taken off, is the task's content to the client lock (S0-5). An
//   archived tag is `TAG_ARCHIVED` to an add; it still comes off a task.
// - `tag.archive` and `tag.unarchive` (#2209): the envelope has asked
//   `tag:manage` of the business, a person's key only. An archived tag leaves
//   the vocabulary `tag.list` reads and no task takes it; unarchive brings it
//   back. A tag of another business, or none, is `NOT_FOUND` on `tagId`.
//
// Choosing a tag is always one of these commands: typed text is never a tag
// until it is created or chosen.

import {
  addTaskTag,
  archiveTag,
  createTag,
  removeTaskTag,
  TAG_NAME_LIMIT,
  tagNameOf,
  unarchiveTag,
} from '../../../core-records/src/index.ts';
import type { TenantQuery } from '../../../core-records/src/index.ts';
import { refuseCommand } from './refusal.ts';
import { applied, refused, type HandlerOutcome } from './outcome.ts';
import type { CommandContext } from './context.ts';
import { heldThenAskedAgain } from './prepare.ts';

type TagContext = Pick<CommandContext, 'session'>;

const NO_TASK = refused(
  refuseCommand('NOT_FOUND', [], ['No live task carries that identifier here.']),
);
const NO_TAG = refused(
  refuseCommand('NOT_FOUND', ['tagId'], ['No tag of this business carries that identifier.']),
);
const ARCHIVED = refused(
  refuseCommand('TAG_ARCHIVED', ['tagId'], ['This tag is archived. Unarchive it to use it again.']),
);

/** `tag.create`: a new name in the business's vocabulary. */
export async function createTagNamed(
  tx: TenantQuery,
  context: TagContext,
  value: unknown,
): Promise<HandlerOutcome> {
  const name = tagNameOf(value);
  if (name === undefined) {
    return refused(
      refuseCommand(
        'FIELD_VALUE_INVALID',
        ['name'],
        [`Send name as text of 1 to ${TAG_NAME_LIMIT} characters, with no control character.`],
      ),
    );
  }
  const made = await createTag(tx, { name, actorId: context.session.actorId });
  if (made.kind === 'taken') {
    return refused(
      refuseCommand(
        'UNIQUE_VALUE_TAKEN',
        ['name'],
        [
          made.archived
            ? 'This business has that tag archived. Unarchive it to use it again.'
            : 'This business already has that tag. Choose it from the list instead.',
        ],
      ),
    );
  }
  return applied(null, null, { tagId: made.tag.id, name: made.tag.name });
}

/** `task.add_tag`: one of the vocabulary's tags onto this task. */
export async function addTagToTask(
  tx: TenantQuery,
  context: CommandContext,
  taskId: string,
  tagId: string,
): Promise<HandlerOutcome> {
  const lost = await heldThenAskedAgain(tx, context, taskId);
  if (lost !== undefined) return lost;
  const added = await addTaskTag(tx, { taskId, tagId, actorId: context.session.actorId });
  if (added === 'no-task') return NO_TASK;
  if (added === 'no-tag') return NO_TAG;
  if (added === 'archived') return ARCHIVED;
  if (added === 'carried') {
    return refused(
      refuseCommand('UNIQUE_VALUE_TAKEN', ['tagId'], ['This task already carries that tag.']),
    );
  }
  return applied(taskId, null, { tagId });
}

/** `task.remove_tag`: the tag off this task; the vocabulary keeps it. */
export async function removeTagFromTask(
  tx: TenantQuery,
  context: CommandContext,
  taskId: string,
  tagId: string,
): Promise<HandlerOutcome> {
  const lost = await heldThenAskedAgain(tx, context, taskId);
  if (lost !== undefined) return lost;
  const removed = await removeTaskTag(tx, { taskId, tagId });
  if (removed === 'no-task') return NO_TASK;
  if (removed === 'not-carried') return NO_TAG;
  return applied(taskId, null, { tagId });
}

/** `tag.archive`: the tag set aside; tasks carrying it keep it. */
export async function archiveTagNamed(
  tx: TenantQuery,
  context: TagContext,
  tagId: string,
): Promise<HandlerOutcome> {
  const done = await archiveTag(tx, { tagId, actorId: context.session.actorId });
  if (done === 'no-tag') return NO_TAG;
  if (done === 'already') return ARCHIVED;
  return applied(null, null, { tagId });
}

/** `tag.unarchive`: the tag back in the vocabulary. */
export async function unarchiveTagNamed(
  tx: TenantQuery,
  _context: TagContext,
  tagId: string,
): Promise<HandlerOutcome> {
  const done = await unarchiveTag(tx, { tagId });
  if (done === 'no-tag') return NO_TAG;
  if (done === 'not-archived') {
    return refused(refuseCommand('TAG_NOT_ARCHIVED', ['tagId'], ['This tag is not archived.']));
  }
  return applied(null, null, { tagId });
}
