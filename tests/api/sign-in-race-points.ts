// SPDX-License-Identifier: AGPL-3.0-only
//
// The stops sign-in-race-endings.test.ts races at (#2717): the five points of
// the business step, and the real API stopped once at one of them while an
// ending commits on another connection.

import { setTimeout as delay } from 'node:timers/promises';
import type { SignInLookup } from '../../packages/core-records/src/identity/sign-in.ts';
import type {
  Database,
  TransactionQuery,
} from '../../packages/core-records/src/tenancy/database.ts';
import { racePools } from './sign-in-race-pools.ts';
import { build } from './sign-in-world.ts';

export const POINTS = [
  'before the lookup',
  'between the lookup and the business transaction',
  'inside the business transaction after its resolution read',
  'inside the business transaction before its key read',
  'after the business transaction commits, before the answer',
] as const;
export type Point = (typeof POINTS)[number];

/** When the ending committed: before the sign-in's business transaction committed, or after it. */
export type Committed = 'before the sign-in committed' | 'after the sign-in committed';

export interface Raced {
  readonly via: ReturnType<typeof build>;
  /** Waits for the ending and says when it committed. Throws if it never ran or failed. */
  readonly committed: () => Promise<Committed>;
}

/**
 * The real API, its sign-in step stopped once at `point` while `ending`
 * commits on another connection. An ending that waits on the sign-in (a lock
 * it holds) is let wait: after two seconds the sign-in goes on, and the ending
 * is counted as committed after it.
 */
export function racedAt(point: Point, ending: () => Promise<void>): Raced {
  const { app: appPool, lookup: lookupPool } = racePools();
  let pending: Promise<void> | undefined;
  let finishedInside = false;
  const fire = async (): Promise<void> => {
    if (pending !== undefined) return;
    pending = ending();
    const first = await Promise.race([
      pending.then(() => 'done' as const),
      delay(2000).then(() => 'waiting' as const),
    ]);
    finishedInside = first === 'done' && point !== POINTS[4];
  };
  const lookup: SignInLookup = {
    async transaction(run, options) {
      if (point === POINTS[0]) await fire();
      return await lookupPool.transaction(run, options);
    },
  };
  const database: Database = {
    log: appPool.log,
    close: async () => await Promise.resolve(),
    async withBusiness(businessId, run, options) {
      if (point === POINTS[1]) await fire();
      const result = await appPool.withBusiness(
        businessId,
        async (tx) => await run(stoppingAt(point, fire, tx)),
        options,
      );
      if (point === POINTS[4]) await fire();
      return result;
    },
  };
  return {
    via: build(lookup, database),
    async committed() {
      if (pending === undefined) throw new Error(`the sign-in never reached "${point}"`);
      await pending;
      return finishedInside ? 'before the sign-in committed' : 'after the sign-in committed';
    },
  };
}

/** `tx`, stopping once at `point` inside the business transaction to `fire` the ending. */
function stoppingAt(
  point: Point,
  fire: () => Promise<void>,
  tx: TransactionQuery,
): TransactionQuery {
  return {
    businessId: tx.businessId,
    savepoint: tx.savepoint,
    async query<Row>(text: string, parameters?: readonly unknown[]) {
      if (point === POINTS[3] && text.includes('select key from public.businesses')) await fire();
      const rows = await tx.query<Row>(text, parameters);
      if (point === POINTS[2] && text.includes('to_regclass(')) await fire();
      return rows;
    },
  };
}
