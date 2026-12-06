// SPDX-License-Identifier: AGPL-3.0-only
//
// A person's own time entries in one window, across every task (#2535). The
// statement names the person and the business, so another person's entries
// and another business's never leave the database. Each entry's task is
// joined only where the readers may read it now (`readableTaskCondition`),
// judged in the same statement: an entry on a task they lost, or one detached
// from a purged task (ORCH58), comes back with no task at all, its minutes
// kept and nothing of the task beside them, not even its id.
//
// A reader outside the business sees a task as its share shows it: the title,
// a shared field, and never the key, which is not one; and never a map or its
// tickets, which reach no client surface (WF-1).

import type { TenantQuery } from '../tenancy/database.ts';
import type { Subject } from '../authority/grants.ts';
import { readableTaskCondition, readableTaskParams } from '../authority/readable-scope.ts';
import { slotOf, TASK_SPINE } from './spine.ts';
import { wayfinderCondition } from './wayfinder.ts';

/** The task an entry names, as its reader may read it now. */
export interface OwnTimeTask {
  readonly id: string;
  readonly key: string | null;
  readonly title: string;
}

/** One of the person's own entries; `task` is null where the reader may not read it. */
export interface OwnTimeEntry {
  readonly id: string;
  readonly startedAt: string;
  readonly endedAt: string | null;
  readonly minutes: number | null;
  readonly note: string;
  readonly source: 'timer' | 'log';
  readonly running: boolean;
  readonly task: OwnTimeTask | null;
}

/** Who reads: their subjects, judged on each task, and whether they are inside the business. */
export interface OwnTimeReader {
  readonly personId: string;
  readonly subjects: readonly Subject[];
  readonly internal: boolean;
}

/** The most entries one answer holds; a week of anyone's work is far fewer. */
export const OWN_TIME_LIMIT = 500;

const KEY = slotOf(TASK_SPINE, 'key');
const TITLE = slotOf(TASK_SPINE, 'title');

interface Row {
  readonly id: string;
  readonly started_at: Date;
  readonly ended_at: Date | null;
  readonly minutes: number | null;
  readonly note: string;
  readonly source: 'timer' | 'log';
  readonly task_id: string | null;
  readonly task_key: string | null;
  readonly task_title: string | null;
}

/**
 * The reader's own live entries started in [since, until), oldest first, and
 * whether more started there than one answer holds. A running timer is among
 * them when it started in the window.
 */
export async function readOwnTimeEntries(
  tx: TenantQuery,
  reader: OwnTimeReader,
  window: { readonly since: string; readonly until: string },
): Promise<{ readonly entries: readonly OwnTimeEntry[]; readonly more: boolean }> {
  const rows = await tx.query<Row>(
    `select e.id, e.started_at, e.ended_at, e.minutes, e.note, e.source,
            r.id as task_id, case when $7::boolean then r.${KEY} end as task_key,
            r.${TITLE} as task_title
       from public.time_entries e
       left join public.records r
         on r.business_id = e.business_id and r.id = e.task_id and r.deleted_at is null
        and ${readableTaskCondition('r', 5, reader.internal)}
        and ($7::boolean or not ${wayfinderCondition('r')})
      where e.business_id = $1 and e.person_id = $2 and e.deleted_at is null
        and e.started_at >= $3::timestamptz and e.started_at < $4::timestamptz
      order by e.started_at, e.id
      limit $8`,
    [
      tx.businessId,
      reader.personId,
      window.since,
      window.until,
      ...readableTaskParams(reader.subjects),
      reader.internal,
      OWN_TIME_LIMIT + 1,
    ],
  );
  return {
    entries: rows.slice(0, OWN_TIME_LIMIT).map((row) => entryOf(row)),
    more: rows.length > OWN_TIME_LIMIT,
  };
}

function entryOf(row: Row): OwnTimeEntry {
  return {
    id: row.id,
    startedAt: row.started_at.toISOString(),
    endedAt: row.ended_at?.toISOString() ?? null,
    minutes: row.minutes,
    note: row.note,
    source: row.source,
    running: row.ended_at === null,
    task:
      row.task_id === null
        ? null
        : { id: row.task_id, key: row.task_key, title: row.task_title ?? '' },
  };
}
