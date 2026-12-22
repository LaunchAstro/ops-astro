// SPDX-License-Identifier: AGPL-3.0-only
//
// Who else is timing a task now, on a member's task read (owner decisions Q76
// and Q77, an exception to RS-VAULT-9). Staff are told names alone; an owner
// or admin of the business is told each start too. Agents and the shared view
// never reach here, so neither is told anyone's time.

import { readOthersWorking } from '../../../core-records/src/index.ts';
import type { Session, TenantQuery } from '../../../core-records/src/index.ts';
import type { TaskTimeView } from '../../../core-wire/src/index.ts';

/** The roles told when each other person started (Q77). */
const SEES_STARTS: ReadonlySet<string> = new Set(['owner', 'admin']);

export function seesOthersStarts(roleKey: string | null): boolean {
  return roleKey !== null && SEES_STARTS.has(roleKey);
}

/** `time` with the others timing `taskId` now, as `session` may be told them. */
export async function withOthersWorking(
  tx: TenantQuery,
  session: Session,
  taskId: string,
  time: TaskTimeView | null,
): Promise<TaskTimeView | null> {
  if (time === null) return null;
  const othersWorking = await readOthersWorking(
    tx,
    taskId,
    session.personId,
    seesOthersStarts(session.roleKey),
  );
  return { ...time, othersWorking };
}
