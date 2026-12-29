// SPDX-License-Identifier: AGPL-3.0-only
//
// A subtask's archive mark and the parent it stands on (#3803). A parent's
// completion marks its unfinished subtasks archived and its reopening takes
// the mark off, so the mark holds only under a parent that is still completed.
// A subtask that comes to stand anywhere else, moved there or back from the
// bin, loses it, or nothing would ever take it off.

import type { TenantQuery } from '../tenancy/database.ts';
import { slotOf, TASK_SPINE } from './spine.ts';

/** Why a step was archived by its parent's completion, the one archiving act today. */
export const PARENT_COMPLETED = 'The parent task was completed.';

const STATE = slotOf(TASK_SPINE, 'state');

/** SQL: the task row `alias` is completed, so its reopening is still to come. */
export const completedTask = (alias: string): string =>
  `exists (select 1 from public.records cs
            where cs.business_id = ${alias}.business_id and cs.id = ${alias}.${STATE}
              and cs.data ->> 'machine_category' = 'completed')`;

/**
 * Whether a task holding `data` loses its mark when put under `parentId`, or at
 * the top level. The caller holds the parent's row, so no completion of it
 * commits between this answer and the write; one after it finds the subtask.
 */
export async function losesArchiveUnder(
  tx: TenantQuery,
  data: Readonly<Record<string, unknown>>,
  parentId: string | null,
): Promise<boolean> {
  if (data['archived_why'] !== PARENT_COMPLETED) return false;
  if (parentId === null) return true;
  const [parent] = await tx.query<{ readonly completed: boolean }>(
    `select ${completedTask('p')} as completed from public.records p
      where p.business_id = $1 and p.id = $2`,
    [tx.businessId, parentId],
  );
  return parent?.completed !== true;
}
