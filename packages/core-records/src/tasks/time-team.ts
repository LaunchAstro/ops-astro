// SPDX-License-Identifier: AGPL-3.0-only
//
// Who is timing what now (#3660, owner decision Q77), for an owner or admin
// of the business: each running entry on a task the reader may read, with the
// person, the task and the start. Whether the reader is an owner or admin is
// the read's question (`time.team`); this store is told what they may read.

import type { ReadableScope } from '../authority/readable-scope.ts';
import type { TenantQuery } from '../tenancy/database.ts';

export interface TeamTimer {
  readonly person: { readonly personId: string; readonly name: string };
  readonly task: {
    readonly id: string;
    readonly key: string | null;
    readonly title: string | null;
  };
  readonly startedAt: string;
}

export async function readTeamTimers(
  tx: TenantQuery,
  readable: ReadableScope,
): Promise<readonly TeamTimer[]> {
  if (!readable.business && readable.records.length === 0) return [];
  const rows = await tx.query<{
    readonly person_id: string;
    readonly name: string;
    readonly task_id: string;
    readonly task_key: string | null;
    readonly title: string | null;
    readonly started_at: Date;
  }>(
    `select e.person_id, p.display_name as name, e.task_id, r.txt_1 as task_key,
            r.txt_4 as title, e.started_at
       from public.time_entries e
       join public.people p on p.business_id = e.business_id and p.id = e.person_id
       join public.records r on r.business_id = e.business_id and r.id = e.task_id
        and r.deleted_at is null
      where e.business_id = $1 and e.ended_at is null and e.deleted_at is null
        and ($2 or e.task_id = any($3::uuid[]))
      order by e.started_at, e.person_id`,
    [tx.businessId, readable.business, readable.records],
  );
  return rows.map((row) => ({
    person: { personId: row.person_id, name: row.name },
    task: { id: row.task_id, key: row.task_key, title: row.title },
    startedAt: row.started_at.toISOString(),
  }));
}
