// SPDX-License-Identifier: AGPL-3.0-only
//
// A person's own running timer in the business, on whatever task (#636). The
// database holds one running timer per person (`time.ts`); this reads it by
// the entry's own fields and never the task's row, so a person who lost
// `task:read` still finds the timer `time.stop` may end (ORCH57) and learns
// nothing of the task beyond the identifier they timed.

import type { TenantQuery } from '../tenancy/database.ts';

/** A person's one running timer, by its entry's own fields: nothing of its task. */
export interface OwnRunningTimer {
  readonly taskId: string;
  readonly entryId: string;
  readonly startedAt: string;
}

/** The person's own running timer in this business, or null. */
export async function readOwnRunningTimer(
  tx: TenantQuery,
  personId: string,
): Promise<OwnRunningTimer | null> {
  const rows = await tx.query<{
    readonly id: string;
    readonly task_id: string;
    readonly started_at: Date;
  }>(
    `select id, task_id, started_at from public.time_entries
      where business_id = $1 and person_id = $2 and ended_at is null and deleted_at is null
      order by started_at, id limit 1`,
    [tx.businessId, personId],
  );
  const row = rows[0];
  return row === undefined
    ? null
    : { taskId: row.task_id, entryId: row.id, startedAt: row.started_at.toISOString() };
}
