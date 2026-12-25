// SPDX-License-Identifier: AGPL-3.0-only
//
// What a pickup tells its worker it may send (#3799): each agent operation the
// door's own delegation checks (`judgeUnder`, the function `authorise` serves
// on) let through for this pickup's delegation on its own task, and whose own
// further authority check, where it has one (`alsoAsks`), passes too. It is
// information for the worker, never a grant: every call is still judged by the
// door. Operations judged on a record the call itself names (a client, a
// party, a review or a revision) are not claimed here, as the pickup cannot
// know which; neither are the pre-pickup and helper rows, which answer to no
// pickup delegation.

import type { Delegation, TenantQuery } from '../../../core-records/src/index.ts';
import { declarationOf, type CommandName } from '../../../core-wire/src/index.ts';
import type { AgentRequest } from './agent-call.ts';
import { judgeUnder } from './agent-judge.ts';
import type { AgentOperation } from './agent-row.ts';

const ON_ITS_TASK: ReadonlySet<string> = new Set(['lease', 'record', 'task']);

/** `reachableUnder` as a pickup is handed it, over the table its row is in: a list, never a grant. */
export type Reaches = (delegation: Delegation, taskId: string) => ReturnType<typeof reachableUnder>;

/**
 * The operations of the agent table this delegation reaches on `taskId`, in name order. The
 * table is handed in by its own pickup row (`agent-operations.ts`), never imported here.
 */
export async function reachableUnder(
  tx: TenantQuery,
  operations: ReadonlyMap<CommandName, AgentOperation>,
  delegation: Delegation,
  taskId: string,
): Promise<readonly CommandName[]> {
  const reached: CommandName[] = [];
  for (const [name, operation] of operations) {
    // One operation at a time, in the pickup's own transaction: reads only.
    // oxlint-disable-next-line no-await-in-loop
    const passes = await operation.open(async (row) => {
      const judged =
        row.authority === 'purpose' ||
        (row.authority === 'record' && ON_ITS_TASK.has(row.subjectTask));
      if (!judged) return false;
      const answer = await judgeUnder(
        tx,
        delegation,
        { request: { command: name } as AgentRequest, declaration: declarationOf(name) },
        row,
        async () => await Promise.resolve(taskId),
      );
      if ('refusal' in answer || answer.decision !== undefined) return false;
      if (row.authority !== 'purpose' || row.alsoAsks === undefined) return true;
      return (await row.alsoAsks(tx, delegation, taskId)) === undefined;
    });
    if (passes) reached.push(name);
  }
  return reached.toSorted();
}
