// SPDX-License-Identifier: AGPL-3.0-only
//
// A read stopped at a chosen statement of its own transaction, on a
// connection of its own, until the case lets it go: the forced schedules of a
// read in flight while other work commits. The read's database wraps each
// transaction's `query`, so nothing in the product waits on the test.

import { expect } from 'vitest';
import {
  connect,
  type Database,
  type TransactionQuery,
} from '../../packages/core-records/src/index.ts';
import { w } from './c39-c-world.ts';
import { latch } from './enrolment-accept-world.ts';
import { within } from './c39-c-race-world.ts';

/** Text the resolved attempt's row carries: a read through `withSession` writes it next. */
export const ATTEMPT_ROW = 'insert into public.authentication_attempts';

/** Text only a read's first statement after resolution carries (the system field keys). */
export const FIRST_READ_STATEMENT = "write_mode = 'system' and deactivated_at is null";

/** Text only a grant check's statement carries (`effectiveGrants`). */
export const GRANT_CHECK = 'select e.id, e.scope_kind, e.scope_id, e.can_delegate';

/** Text only the capabilities read's first statement carries (`readCapabilities`). */
export const CAPABILITIES = 'select distinct collection, action, scope_kind, scope_id';

/** Where a read stops: before the `nth` statement (from 1) carrying `text`. */
export interface Stop {
  readonly text: string;
  readonly nth?: number;
}

/** Every transaction of `db` with its query stopped before the statement `stop` names. */
function stoppedBefore(
  db: Database,
  stop: Stop,
  reached: () => void,
  gate: Promise<void>,
): Database {
  let seen = 0;
  const stopping = (tx: TransactionQuery): TransactionQuery => ({
    businessId: tx.businessId,
    query: async <Row>(text: string, parameters?: readonly unknown[]) => {
      if (text.includes(stop.text)) {
        seen += 1;
        if (seen === (stop.nth ?? 1)) {
          reached();
          await gate;
        }
      }
      return await tx.query<Row>(text, parameters);
    },
    savepoint: async (work) => await tx.savepoint(async (inner) => await work(stopping(inner))),
  });
  return {
    log: db.log,
    close: async () => await db.close(),
    withBusiness: async (business, run, options) =>
      await db.withBusiness(business, async (tx) => await run(stopping(tx)), options),
  };
}

/** A read in flight: its answer once let go, the stop reached, and the gate. */
export interface StoppedRead {
  readonly answer: Promise<string>;
  readonly reached: Promise<void>;
  /** Opens the gate, after proving the read is still waiting there. */
  readonly letGo: () => void;
}

/**
 * `read` run on its own connection, stopped at `stop` until let go; it answers a code. A read
 * that answers without stopping fails `reached` at once rather than waiting out the bound.
 */
export function stoppedRead(
  stop: Stop,
  read: (db: Database) => Promise<string>,
  what: string,
): StoppedRead {
  const [reached, gate] = [latch(), latch()];
  const db = connect(w.db.appUrl);
  let answered = false;
  const answer = within(
    read(stoppedBefore(db, stop, reached.open, gate.opened)).finally(() => {
      answered = true;
    }),
    what,
  ).finally(async () => await db.close());
  return {
    answer,
    reached: within(
      Promise.race([
        reached.opened,
        answer.then((code) => {
          throw new Error(`NEVER_STOPPED: ${what} answered ${code} first`);
        }),
      ]),
      `reaching the stop of ${what}`,
    ),
    letGo: () => {
      expect(answered, `${what} waited at the stop`).toBe(false);
      gate.open();
    },
  };
}
