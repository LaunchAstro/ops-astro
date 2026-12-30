// SPDX-License-Identifier: AGPL-3.0-only
//
// What the operator is told of a business's stored files (#4004): how many are still owed after a
// day, and how many still wait for their check after an hour. Each kind once in 24 hours.

import { payloadDigest } from '../../../core-digest/src/index.ts';
import { tryAdvisoryLock, type TenantQuery } from '../../../core-records/src/index.ts';
import { writeAuditEvent } from './audit.ts';
import { sweepWorker } from './file-scan-audit.ts';

/** What is still owed after this long is told as stuck. */
const STUCK_AFTER = '24 hours';
/** A file that has waited this long to be checked is told as waiting. */
const WAITED_AFTER = '1 hour';

export const TOLD_STUCK = 'reference.clean_up_stuck';
export const TOLD_WAITING = 'reference.check_overdue';

/** What is still owed after a day: refused files' objects, and removals. */
async function countStuck(tx: TenantQuery): Promise<number> {
  const [row] = await tx.query<{ readonly stuck: number }>(
    `select ((select count(*) from public.file_scans
               where business_id = $1 and state = 'refused' and refusal <> 'missing'
                 and object_removed_at is null
                 and landed_at < clock_timestamp() - $2::interval)
           + (select count(*) from public.client_references
               where business_id = $1 and status = 'removing'
                 and updated_at < clock_timestamp() - $2::interval))::int as stuck`,
    [tx.businessId, STUCK_AFTER],
  );
  return row?.stuck ?? 0;
}

/**
 * Files that have waited over an hour for their check, however often the scanner put them off. A
 * file being removed keeps its scan's row until it is gone, so the file's own state is asked too.
 */
async function countWaiting(tx: TenantQuery): Promise<number> {
  const [row] = await tx.query<{ readonly waiting: number }>(
    `select count(*)::int as waiting from public.file_scans s
       join public.client_references r
         on r.business_id = s.business_id and r.id = s.reference_id and r.status = 'waiting'
      where s.business_id = $1 and s.state in ('waiting', 'claimed')
        and s.waiting_since < clock_timestamp() - $2::interval`,
    [tx.businessId, WAITED_AFTER],
  );
  return row?.waiting ?? 0;
}

interface Telling {
  readonly signal: 'stored-file-stuck' | 'stored-file-waiting';
  readonly command: string;
  readonly count: (tx: TenantQuery) => Promise<number>;
}
export const STUCK: Telling = {
  signal: 'stored-file-stuck',
  command: TOLD_STUCK,
  count: countStuck,
};
export const WAITING: Telling = {
  signal: 'stored-file-waiting',
  command: TOLD_WAITING,
  count: countWaiting,
};

/**
 * How many are found, and their one signal to the operator in 24 hours. A pass runs many times an
 * hour and the application reads nothing of the outbox, so the worker's own audit entry marks the
 * telling. It is written with the signal: neither stands without the other. Each kind has its own
 * mark, so one never silences the other. A second pass at the same moment leaves the telling to
 * the first.
 */
export async function tellOf(
  tx: TenantQuery,
  { signal, command, count }: Telling,
): Promise<number> {
  const found = await count(tx);
  if (found === 0) return 0;
  if (!(await tryAdvisoryLock(tx, `file-sweep:${signal}:${tx.businessId.toLowerCase()}`))) {
    return found;
  }
  // Two days' marks, so that midnight does not ring twice; by their identity, which is indexed.
  const [mark] = await tx.query<{ readonly today: string; readonly told: boolean }>(
    `with days as (
       select $3 || to_char(moment at time zone 'UTC', 'YYYYMMDD') as today,
              $3 || to_char((moment - interval '1 day') at time zone 'UTC', 'YYYYMMDD')
                as yesterday, moment
         from (select clock_timestamp() as moment) as clock)
     select today, exists (
              select 1 from public.audit_events a
               where a.business_id = $1 and a.operation_id in (today, yesterday)
                 and a.command = $2 and a.occurred_at > moment - interval '24 hours') as told
       from days`,
    [tx.businessId, command, `file-sweep:${signal}:`],
  );
  if (mark === undefined || mark.told) return found;
  // Its kind alone: no file, client, person or business is named to whoever reads the alert.
  await tx.query('insert into ops.api_events (kind) values ($1)', [signal]);
  await writeAuditEvent(tx, {
    actorId: await sweepWorker(tx),
    command,
    operationId: mark.today,
    outcome: 'applied',
    payloadDigest: payloadDigest({ signal, found }),
  });
  return found;
}
