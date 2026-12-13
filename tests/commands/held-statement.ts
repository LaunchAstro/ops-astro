// SPDX-License-Identifier: AGPL-3.0-only
//
// A command held part-way through: its transaction answers a named statement, then waits while the
// test changes what the command reads, then goes on. The held command runs on a connection of its
// own, as each side of a race has: a test world's pool holds one connection.

import { connect, type Database } from '../../packages/core-records/src/tenancy/database.ts';
import type { TransactionQuery } from '../../packages/core-records/src/tenancy/transaction.ts';

const NOTHING = (): void => undefined;

/** A promise and the call that settles it. */
function signal(): { readonly fire: () => void; readonly fired: Promise<void> } {
  let settle = NOTHING;
  const fired = new Promise<void>((resolve) => {
    settle = resolve;
  });
  return { fire: () => settle(), fired };
}

interface Gate {
  readonly marker: string;
  readonly occurrence: number;
  readonly seen: { count: number };
  readonly reached: () => void;
  readonly held: Promise<void>;
}

/** A transaction whose `occurrence`th statement naming `marker`, once answered, waits for `held`. */
function holding(tx: TransactionQuery, gate: Gate): TransactionQuery {
  return new Proxy(tx, {
    get(target, key) {
      if (key === 'query')
        return async (sql: string, args?: readonly unknown[]) => {
          const rows = await target.query(sql, args as never);
          if (sql.includes(gate.marker) && ++gate.seen.count === gate.occurrence) {
            gate.reached();
            await gate.held;
          }
          return rows;
        };
      if (key === 'savepoint')
        return async (work: (inner: TransactionQuery) => Promise<void>) =>
          await target.savepoint(async (inner) => await work(holding(inner, gate)));
      const value: unknown = Reflect.get(target, key, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}

/**
 * What `run` answers on a database of its own whose `occurrence`th statement naming `marker` waits
 * while `meanwhile` runs. A command that ends without that statement is no race: it fails, and
 * never waits for ever.
 */
export async function heldAt<T>(
  appUrl: string,
  marker: string,
  run: (database: Database) => Promise<T>,
  meanwhile: () => Promise<void>,
  occurrence = 1,
): Promise<T> {
  const seen = { count: 0 };
  const at = signal();
  const release = signal();
  const own = connect(appUrl);
  const database: Database = {
    log: own.log,
    close: async () => await own.close(),
    withBusiness: async (business, work, options) =>
      await own.withBusiness(
        business,
        async (tx) =>
          await work(
            holding(tx, { marker, occurrence, seen, reached: at.fire, held: release.fired }),
          ),
        options,
      ),
  };
  const running = run(database);
  try {
    await Promise.race([
      at.fired,
      running.then(() => {
        throw new Error(`the command ended before a statement naming ${marker}`);
      }),
    ]);
    try {
      await meanwhile();
    } finally {
      release.fire();
    }
    return await running;
  } finally {
    await own.close();
  }
}
