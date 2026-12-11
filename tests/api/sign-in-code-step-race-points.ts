// SPDX-License-Identifier: AGPL-3.0-only
//
// The stops sign-in-code-step-races.test.ts races at: the code step's real
// sequence (the lookup, the business admission, the lookup again, the act's
// `before` transaction, the provider's verify, the act's record transaction),
// stopped once at one named hook while an ending commits on its own
// connection. Every boundary the step crosses is written to a log, so a case
// says from what it saw, never from a timer, where the ending fell.

import { setTimeout as delay } from 'node:timers/promises';
import { lockLoginFactors } from '../../packages/core-records/src/identity/second-factor.ts';
import type {
  AdminConnection,
  Database,
} from '../../packages/core-records/src/tenancy/database.ts';
import { gate, hold, waitingOn } from '../support/lock-waits.ts';
import { world } from './sign-in-world.ts';

export const STOPS = {
  S1: 'at the entry to the first lookup transaction',
  L1: "after the first lookup returned, before the admission's transaction",
  S2: 'inside the admission, after its standing read and before its key read',
  S3: "at the entry to the act's before transaction",
  S4: 'at the entry to the record transaction, after the provider answered',
  S5: "inside the record transaction at its savepoint factor_act, before the act's check",
  S6: "inside the record transaction, its audit insert waiting on the ending's audit chain",
  S7: 'after the record transaction committed, before the answer',
} as const;
export type Stop = keyof typeof STOPS;

/** The event each stop comes straight after, on the stable path. */
export const ANCHORS: Readonly<Record<Stop, string>> = {
  S1: 'lookup 1 entered',
  L1: 'lookup 1 returned',
  S2: 'business 1 entered',
  S3: 'business 2 entered',
  S4: 'business 3 entered',
  S5: 'business 3 entered',
  S6: 'business 3 entered',
  S7: 'business 3 returned',
};

/** The boundaries the stable code step crosses, in order, whatever the provider answers. */
export const SEQUENCE: readonly string[] = [1, 2]
  .flatMap((n) => [
    `lookup ${n} entered`,
    `lookup ${n} returned`,
    `business ${n} entered`,
    `business ${n} returned`,
  ])
  .concat(['business 3 entered', 'business 3 returned']);

/** Which transaction the ending committed against, as the hooks and the audit chain report it. */
export type Order =
  | "before the admission's commit"
  | "between the admission and the act's before"
  | "between the act's before and the record transaction"
  | 'inside the record transaction'
  | 'after the record transaction committed';

export type Note = (event: string) => void;
/** What runs at the stop: `go` lets the step on, `settled` is when all it started has finished. */
export type Schedule = (note: Note) => {
  readonly go: Promise<void>;
  readonly settled: Promise<void>;
};
/** An ending, committed through `database` (a held one at S6). */
export type End = (database: Database) => Promise<void>;

const admin = (): Pick<AdminConnection, 'execute'> => world.db.admin;

/** Whether some backend of this database other than the asker's waits on a lock now. */
async function someoneWaits(): Promise<boolean> {
  const rows = await admin().execute<{ readonly waits: boolean }>(
    `select exists (select 1 from pg_stat_activity where datname = current_database()
       and pid <> pg_backend_pid() and wait_event_type = 'Lock') as waits`,
  );
  return rows[0]?.waits === true;
}

/**
 * The ending fired and the step held until it commits, or until the ending is
 * seen waiting on a lock (the step holds what it needs), or two seconds pass.
 * Neither of the last two picks the order: they only let the step go on.
 */
export function plainly(end: End): Schedule {
  return (note) => {
    note('ending fired');
    const state = { finished: false };
    const settled = (async () => {
      await end(world.db.app);
      state.finished = true;
      note('ending done');
    })();
    const go = (async () => {
      const until = Date.now() + 2000;
      while (!state.finished && Date.now() < until) {
        // oxlint-disable-next-line no-await-in-loop -- one look at a time
        if (await someoneWaits()) {
          note('ending seen waiting on a lock');
          break;
        }
        // oxlint-disable-next-line no-await-in-loop -- one look at a time
        await delay(10);
      }
      note('step free');
    })();
    return { go, settled };
  };
}

/**
 * S5 on a good answer: the login's factor lock held on a connection of the
 * test's own, the step seen blocked on it, the ending committed, the lock let go.
 */
export function behindTheFactorLock(subject: string, end: End): Schedule {
  return (note) => {
    const taken = hold(world.db.appUrl, world.alpha, async (tx) => {
      await lockLoginFactors(tx, subject);
    });
    const go = taken.then(() => note('factor lock held'));
    const settled = (async () => {
      const holder = await taken;
      await waitingOn(admin(), 'advisory', 'pg_advisory_xact_lock(');
      note('step seen waiting on the factor lock');
      note('ending fired');
      const done = end(world.db.app).then(() => note('ending done'));
      // The ending needs nothing the step holds; two seconds only keep a mistake from stalling.
      await Promise.race([done.catch(() => null), delay(2000)]);
      await holder.letGo();
      note('step free');
      await done;
    })();
    return { go, settled };
  };
}

/** A database whose first transaction holds before its commit until `commit` is called. */
function heldBeforeCommit(inner: Database): {
  readonly database: Database;
  readonly holding: Promise<void>;
  readonly commit: () => void;
} {
  const holding = gate();
  const commit = gate();
  const database: Database = {
    log: inner.log,
    close: async () => await Promise.resolve(),
    async withBusiness(businessId, run, options) {
      return await inner.withBusiness(
        businessId,
        async (tx) => {
          const result = await run(tx);
          holding.release();
          await commit.promise;
          return result;
        },
        options,
      );
    },
  };
  return { database, holding: holding.promise, commit: commit.release };
}

/**
 * S6: the ending's transaction takes the business's audit chain and is held
 * before its commit; the step is let send its audit insert, seen waiting on
 * that chain, and only then does the ending commit and let the chain go.
 */
export function behindTheEndingsChain(end: End): Schedule {
  return (note) => {
    const held = heldBeforeCommit(world.db.app);
    note('ending fired');
    const done = end(held.database).then(() => note('ending done'));
    const go = Promise.race([held.holding, done]).then(() =>
      note('ending holds the chain, uncommitted'),
    );
    const settled = (async () => {
      await go;
      await waitingOn(admin(), 'advisory', 'insert into audit_events');
      note("step seen waiting on the ending's chain");
      held.commit();
      await done;
      note('step free');
    })();
    return { go, settled };
  };
}
