// SPDX-License-Identifier: AGPL-3.0-only
//
// Whether a conversation's caller may read a task (#3812): the one rule a
// task's own read uses (`readableTaskCondition`), asked in the statement that
// reads, so staff who reach a task through its client, or a ticket through its
// map, are answered as `task.read` answers them, and nobody else is.
//
// Conversations are the team's: a caller with no membership is told nothing of
// one. A role that is not the team's is still never let through a map to its
// tickets (WF-1).

import {
  INTERNAL_ROLE_KEYS,
  readableTaskCondition,
  readableTaskParams,
  readsWholeBusiness,
  subjectsOf,
  type Session,
  type TenantQuery,
} from '../../../core-records/src/index.ts';

/** SQL: task row `alias` is readable by the subjects in `$firstParam` and the next. */
export const readableTo = (session: Session, alias: string, firstParam: number): string =>
  readableTaskCondition(
    alias,
    firstParam,
    session.roleKey !== null && INTERNAL_ROLE_KEYS.includes(session.roleKey),
  );

/**
 * SQL: the subjects in `$firstParam` and the next (`readableTaskParams`) may
 * read the task `id` names in the business `$1`. A business-wide grant covers a
 * task that has gone from the store too; every other arm needs the task's row.
 */
export const readsTask = (session: Session, id: string, firstParam: number): string =>
  `(${readsWholeBusiness('$1::uuid', firstParam)}
    or exists (select 1 from public.records rt
                where rt.business_id = $1::uuid and rt.id = ${id}
                  and ${readableTo(session, 'rt', firstParam)}))`;

/** Whether the caller may read this task now; no lock is taken or waited on. */
export async function mayReadTask(
  tx: TenantQuery,
  session: Session,
  taskId: string,
): Promise<boolean> {
  const [row] = await tx.query<{ readonly reads: boolean }>(
    `select ${readsTask(session, '$2::uuid', 3)} as reads`,
    [tx.businessId, taskId, ...readableTaskParams(subjectsOf(session))],
  );
  return row?.reads === true;
}
