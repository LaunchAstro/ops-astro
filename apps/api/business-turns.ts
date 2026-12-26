// SPDX-License-Identifier: AGPL-3.0-only
//
// The turns a recurring pass gives its businesses (`passDeployment`, #841):
// every business has its turn at one phase before any has the next. A business
// whose key does not resolve, or whose phase fails, is a failure by name and
// has no later phase in this pass; the businesses after it go on.

import type { BusinessId, TenantQuery } from '../../packages/core-records/src/index.ts';
import type { Classification, Reconciled } from '../../packages/core-runtime/src/index.ts';
import { faultCode } from './alerts/sink.ts';

/** One business in a pass, with what its phases have committed so far. */
export interface Turn {
  readonly key: string;
  readonly businessId: BusinessId;
  readonly classified: Classification[];
  readonly reconciled: Reconciled[];
}

/** A business the pass could not finish, and why. */
export interface FailedBusiness {
  readonly key: string;
  readonly problem: string;
}

export interface Turns {
  /** Run one phase for each business still standing. `named` is what the problem says of the failure. */
  readonly each: (
    run: (turn: Turn) => Promise<void>,
    named: (key: string, cause: unknown) => string,
  ) => Promise<void>;
  readonly standing: () => readonly Turn[];
  readonly failures: readonly FailedBusiness[];
}

/** One phase of a pass, as one transaction on the business's rows. */
export type Phase<T> = (tx: TenantQuery) => Promise<readonly T[]>;

/**
 * Resolve the keys, each on its own: two keys naming one business give it one
 * turn, and `unresolved` is the problem of a key that names none.
 */
export async function openTurns(
  resolveBusiness: (businessKey: string) => Promise<string | undefined>,
  keys: readonly string[],
  unresolved: (key: string) => string,
): Promise<Turns> {
  const failures: FailedBusiness[] = [];
  let turns: Turn[] = [];
  for (const key of keys) {
    try {
      // One key at a time, on the resolver's single connection.
      // eslint-disable-next-line no-await-in-loop
      const businessId = await resolveBusiness(key);
      if (businessId === undefined) failures.push({ key, problem: unresolved(key) });
      else if (!turns.some((turn) => turn.businessId === businessId)) {
        turns.push({ key, businessId, classified: [], reconciled: [] });
      }
    } catch (cause) {
      // The code only: a database error's text can carry a value.
      const problem = `the lookup of business key ${JSON.stringify(key)} failed: ${faultCode(cause)}`;
      failures.push({ key, problem });
    }
  }
  const each: Turns['each'] = async (run, named) => {
    const standing: Turn[] = [];
    for (const turn of turns) {
      try {
        // Sequential by design: one tenant's transaction commits or rolls back
        // before the next one opens.
        // eslint-disable-next-line no-await-in-loop
        await run(turn);
        standing.push(turn);
      } catch (cause) {
        failures.push({ key: turn.key, problem: named(turn.key, cause) });
      }
    }
    turns = standing;
  };
  return { each, standing: () => turns, failures };
}
