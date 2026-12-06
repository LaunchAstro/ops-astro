// SPDX-License-Identifier: AGPL-3.0-only
//
// The tag writes in `duplicate-kinds.ts`'s table whose plant is a reason
// (MP-4-11, #2209), spread into `DECLARED`, which is at its line cap. The
// `tag.create` row there plants the canary tag and adds it.

import type { Carry } from './duplicate-kinds.ts';

export const TAG_KINDS: Readonly<
  Record<string, { readonly carry: Carry; readonly plant: string }>
> = {
  'task.add_tag': { carry: 'not carried', plant: 'planted by the tag.create row, which adds it' },
  'task.remove_tag': { carry: 'not carried', plant: 'removes a tag' },
  'tag.archive': { carry: 'not carried', plant: 'a tag of the vocabulary set aside, not content' },
  'tag.unarchive': { carry: 'not carried', plant: 'a tag brought back, not task content' },
};
