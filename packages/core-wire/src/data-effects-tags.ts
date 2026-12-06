// SPDX-License-Identifier: AGPL-3.0-only
//
// S0-5: the tag commands' data effects (MP-4-11, #2209), spread into
// `COMMAND_EFFECTS`. The vocabulary is the business's, so a new tag and an
// archive or unarchive write `tags`; a task's tags are its content to the
// client lock.

import { business, client, writing, type DataEffects } from './data-effects-types.ts';
import { READ } from './data-effects-shapes.ts';

type TagCommandName =
  'tag.list' | 'tag.create' | 'tag.archive' | 'tag.unarchive' | 'task.add_tag' | 'task.remove_tag';

export const TAG_EFFECTS: { readonly [Name in TagCommandName]: DataEffects } = {
  'tag.list': READ,
  'tag.create': writing(business('tags')),
  'tag.archive': writing(business('tags')),
  'tag.unarchive': writing(business('tags')),
  'task.add_tag': writing(client('task_tags')),
  'task.remove_tag': writing(client('task_tags')),
};
