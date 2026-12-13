// SPDX-License-Identifier: AGPL-3.0-only
//
// The client book a team member reads (`client.list`): the live clients the
// caller's grants reach, as `clientsReached` lists them, each with its
// industry and its open tasks. The open count is judged in the same
// statement as the client reach, over only the tasks the reader may read now.

import type { TenantQuery } from '../tenancy/database.ts';
import type { Subject } from '../authority/grants.ts';
import { readableTaskCondition, readableTaskParams } from '../authority/readable-scope.ts';
import { slotOf, TASK_SPINE } from '../tasks/spine.ts';
import type { ClientRow } from './client-row.ts';
import { REACH, REACHED_CLIENTS, reachParams } from './client-reach.ts';

const CLIENT = slotOf(TASK_SPINE, 'client');
const STATE = slotOf(TASK_SPINE, 'state');

/** A live client in the book, with the two facts the team reads beside its name. */
export interface ClientBookRow extends ClientRow {
  /** The industry its record holds, or null where none is set. */
  readonly industry: string | null;
  /** Its open tasks these subjects may read now: live, neither completed nor cancelled. */
  readonly open: number;
}

/**
 * The live clients these subjects' grants reach, as `clientsReached` lists
 * them, each with its industry and its open tasks, or null when they hold no
 * live grant at all. One statement judges the client reach and each task's
 * read reach (`readableTaskCondition`), so a grant that lapses mid-read
 * reaches nothing in it, and a task the reader may not open is never counted.
 * A grant at a client reaches its record, not its tasks.
 */
export async function clientBook(
  tx: TenantQuery,
  subjects: readonly Subject[],
): Promise<readonly ClientBookRow[] | null> {
  const rows = await tx.query<{
    readonly held: boolean;
    readonly client_id: string | null;
    readonly name: string | null;
    readonly industry: string | null;
    readonly open: string | null;
  }>(
    `${REACH}
     select exists (select 1 from mine) as held, c.id as client_id, c.name,
            (select nullif(btrim(rec.data ->> 'industry'), '') from public.records rec
               join public.record_types rt
                 on rt.business_id = rec.business_id and rt.id = rec.record_type_id
              where rec.business_id = c.business_id and rec.id = c.id and rt.key = 'client'
                and rec.deleted_at is null) as industry,
            (select count(*) from public.records r
               join public.record_types t on t.business_id = r.business_id and t.id = r.record_type_id
               left join public.records s on s.business_id = r.business_id and s.id = r.${STATE}
              where r.business_id = c.business_id and t.key = 'task' and r.${CLIENT} = c.id
                and r.deleted_at is null
                and coalesce(s.data ->> 'machine_category', '') not in ('completed', 'cancelled')
                and ${readableTaskCondition('r', 6)})::text as open
       from (select 1) as one ${REACHED_CLIENTS}
      order by lower(c.name), c.id`,
    [...reachParams(tx, subjects, null, true), ...readableTaskParams(subjects)],
  );
  if (rows[0]?.held !== true) return null;
  return rows.flatMap((row) =>
    row.client_id === null || row.name === null
      ? []
      : [
          {
            clientId: row.client_id,
            name: row.name,
            industry: row.industry,
            open: Number(row.open ?? 0),
          },
        ],
  );
}
