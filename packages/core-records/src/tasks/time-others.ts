// SPDX-License-Identifier: AGPL-3.0-only
//
// Who else is timing a task now (owner decisions Q76 and Q77), beside the
// reader's own time in `time.ts`.

import type { TenantQuery } from '../tenancy/database.ts';
import { isUuid } from '../tenancy/ids.ts';

/** Someone else timing a task now; `startedAt` is set only for an owner or admin (Q77). */
export interface OtherWorking {
  readonly person: { readonly personId: string; readonly name: string };
  readonly startedAt?: string;
}

/**
 * The other people timing a task now (Q76, Q77: an exception to RS-VAULT-9).
 * A staff reader is told names alone: no start leaves the database for them.
 * An owner or admin of the business (`withStarts`) is told each start too.
 * The reader is never among them; nothing else of anyone's time is read.
 */
export async function readOthersWorking(
  tx: TenantQuery,
  taskId: string,
  readerPersonId: string,
  withStarts: boolean,
): Promise<readonly OtherWorking[]> {
  if (!isUuid(taskId)) return [];
  const rows = await tx.query<{
    readonly person_id: string;
    readonly name: string;
    readonly started_at: Date | null;
  }>(
    `select e.person_id, p.display_name as name,
            case when $4 then e.started_at end as started_at
       from public.time_entries e
       join public.people p on p.business_id = e.business_id and p.id = e.person_id
      where e.business_id = $1 and e.task_id = $2::uuid and e.person_id <> $3
        and e.ended_at is null and e.deleted_at is null
      order by e.started_at, e.person_id`,
    [tx.businessId, taskId, readerPersonId, withStarts],
  );
  return rows.map((row): OtherWorking => {
    const person = { personId: row.person_id, name: row.name };
    return withStarts && row.started_at !== null
      ? { person, startedAt: row.started_at.toISOString() }
      : { person };
  });
}
