// SPDX-License-Identifier: AGPL-3.0-only
//
// Which tasks a conversation's own words may name to its reader (#3812): the
// task it was opened on, the page beside it and what its wrap-up points at,
// each judged by the rule in `commands/conversation-task-reads.ts`.

import {
  readableTaskParams,
  readsWholeBusiness,
  slotOf,
  subjectsOf,
  TASK_SPINE,
  type Session,
  type TenantQuery,
} from '../../../core-records/src/index.ts';
import {
  addressReader,
  taskOfAddress,
  type ReadsAddress,
  type WrapUpRow,
} from '../commands/conversation-contents.ts';
import { readableTo, readsTask } from '../commands/conversation-task-reads.ts';

const KEY = slotOf(TASK_SPINE, 'key');

/**
 * SQL for a `conversations` row: it was opened on no task, or on one the reader
 * in `$3` and `$4` may read.
 */
export const scopeShown = (session: Session): string =>
  `(conversations.scope_record_id is null
    or ${readsTask(session, 'conversations.scope_record_id', 3)})`;

/** Every address a wrap-up points at. */
const pointedAt = (wrapUp: WrapUpRow | undefined): readonly string[] =>
  wrapUp === undefined
    ? []
    : [...wrapUp.items.flatMap((item) => item.pointers), ...wrapUp.left_open].map(
        (pointer) => pointer.address,
      );

/**
 * The reader's check on the page's address and the wrap-up's: each task they
 * name, by id or by its live key in this business, judged in one statement. A
 * key that names nothing and one that names a task out of reach are one answer.
 */
export async function addressesRead(
  tx: TenantQuery,
  session: Session,
  page: string | null,
  wrapUp: WrapUpRow | undefined,
): Promise<ReadsAddress> {
  const named = [...(page === null ? [] : [page]), ...pointedAt(wrapUp)].flatMap(
    (address) => taskOfAddress(address) ?? [],
  );
  const [row] = await tx.query<{ readonly whole: boolean; readonly tasks: readonly string[] }>(
    `select ${readsWholeBusiness('$1::uuid', 3)} as whole,
            array(select asked.task from unnest($2::text[]) as asked (task)
                   where exists (
                     select 1 from public.records rt
                       join public.record_types tt
                         on tt.business_id = rt.business_id and tt.id = rt.record_type_id
                        and tt.key = 'task'
                      where rt.business_id = $1::uuid
                        and (rt.id::text = asked.task
                             or (rt.deleted_at is null and lower(rt.${KEY}) = asked.task))
                        and ${readableTo(session, 'rt', 3)})
            ) as tasks`,
    [tx.businessId, [...new Set(named)], ...readableTaskParams(subjectsOf(session))],
  );
  return addressReader(row?.whole === true, new Set(row?.tasks));
}
