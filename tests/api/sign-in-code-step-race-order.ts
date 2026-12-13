// SPDX-License-Identifier: AGPL-3.0-only
//
// The code step over hooked pools (sign-in-code-step-race-points.ts), and the
// order an ending committed in against the step's transactions. Order is read
// from what was seen: an ending that finished while the step was held, or
// blocked behind a lock the test controls, finished before that transaction
// could commit; for the rest, the audit chain, whose places are given under
// its transaction-scoped lock, is the order the transactions committed in.

import type { SignInLookup } from '../../packages/core-records/src/identity/sign-in.ts';
import type {
  Database,
  TransactionQuery,
} from '../../packages/core-records/src/tenancy/database.ts';
import { racePools } from './sign-in-race-pools.ts';
import { build, world } from './sign-in-world.ts';
import type { Note, Order, Schedule, Stop } from './sign-in-code-step-race-points.ts';

export interface CodeRace {
  readonly via: ReturnType<typeof build>;
  /** Every boundary, stop and schedule event, in the order seen. */
  readonly log: readonly string[];
  /** What each business transaction decided, when it refused: `business 2: AUTH_ACCESS_ENDED`. */
  readonly decided: readonly string[];
  /** What each transaction decided and what the stop's schedule saw, for the case's report row. */
  readonly row: () => string;
  /** How many times the stop's hook was met. */
  readonly reached: () => number;
  /** Waits for what the stop started. Throws if the stop was never reached. */
  readonly settled: () => Promise<void>;
  /** Waits for what the stop started; the order the ending (`operation`) committed in. */
  readonly order: (operation: string) => Promise<Order>;
}

interface Seen {
  readonly log: string[];
  readonly decided: string[];
  /** The audit events each business transaction wrote, by its number. */
  readonly audits: Map<number, string[]>;
  started?: ReturnType<Schedule>;
  reached: number;
}

/** The code step's API, stopped once at `stop` to run `schedule`. */
export function racedCodeStep(stop: Stop, schedule: Schedule): CodeRace {
  const { app, lookup } = racePools();
  const seen: Seen = { log: [], decided: [], audits: new Map(), reached: 0 };
  const note: Note = (event) => {
    seen.log.push(event);
  };
  const at = async (here: Stop): Promise<void> => {
    if (here !== stop) return;
    seen.reached += 1;
    if (seen.started !== undefined) return;
    note(`stop ${stop}`);
    seen.started = schedule(note);
    // Read by `settled` or `order`; a case that fails first must not leave it unhandled.
    void seen.started.settled.catch(() => null);
    await seen.started.go;
  };
  let lookups = 0;
  const hookedLookup: SignInLookup = {
    async transaction(run, options) {
      lookups += 1;
      const n = lookups;
      note(`lookup ${n} entered`);
      if (n === 1) await at('S1');
      const result = await lookup.transaction(run, options);
      note(`lookup ${n} returned`);
      if (n === 1) await at('L1');
      return result;
    },
  };
  return {
    via: build(hookedLookup, hookedDatabase(app, seen, at)),
    log: seen.log,
    decided: seen.decided,
    reached: () => seen.reached,
    row: () =>
      `decided: ${seen.decided.join('; ') || 'none'} | seen: ${seen.log
        .filter((each) => !/^(lookup|business) \d /u.test(each))
        .join(' > ')}`,
    settled: async () => await settledAt(stop, seen),
    async order(operation) {
      await settledAt(stop, seen);
      return orderOf(stop, seen.log, await chainOf(operation, seen.audits));
    },
  };
}

async function settledAt(stop: Stop, seen: Seen): Promise<void> {
  if (seen.started === undefined) throw new Error(`the step never reached ${stop}`);
  await seen.started.settled;
}

function hookedDatabase(app: Database, seen: Seen, at: (here: Stop) => Promise<void>): Database {
  let transactions = 0;
  return {
    log: app.log,
    close: async () => await Promise.resolve(),
    async withBusiness(businessId, run, options) {
      transactions += 1;
      const n = transactions;
      seen.log.push(`business ${n} entered`);
      if (n === 2) await at('S3');
      if (n === 3) await at('S4');
      const result = await app.withBusiness(
        businessId,
        async (tx) => await run(hookedQuery(n, tx, seen, at)),
        options,
      );
      seen.log.push(`business ${n} returned`);
      const refused = refusalOf(result);
      if (refused !== undefined) seen.decided.push(`business ${n}: ${refused}`);
      if (n === 3) await at('S7');
      return result;
    },
  };
}

/** A transaction's refusal: a code refused, or an admission that found nothing. */
function refusalOf(result: unknown): string | undefined {
  if (typeof result !== 'object' || result === null) return undefined;
  const shaped = result as { readonly refused?: unknown; readonly code?: unknown; found?: unknown };
  if (shaped.refused === true) return String(shaped.code);
  return shaped.found === 'none' || shaped.found === 'unavailable'
    ? `admission ${String(shaped.found)}`
    : undefined;
}

function hookedQuery(
  n: number,
  tx: TransactionQuery,
  seen: Seen,
  at: (here: Stop) => Promise<void>,
): TransactionQuery {
  return {
    businessId: tx.businessId,
    savepoint: tx.savepoint,
    async query<Row>(text: string, parameters?: readonly unknown[]) {
      const audit = text.includes('insert into audit_events');
      if (n === 1 && text.includes('select key from public.businesses')) await at('S2');
      if (n === 3 && audit && (seen.audits.get(3) ?? []).length === 0) await at('S6');
      const rows = await tx.query<Row>(text, parameters);
      if (audit) {
        const id = String((rows[0] as { readonly id?: unknown } | undefined)?.id);
        seen.audits.set(n, [...(seen.audits.get(n) ?? []), id]);
      }
      if (n === 3 && text === 'savepoint factor_act') await at('S5');
      return rows;
    },
  };
}

/** Places in alpha's audit chain: the ending's first, and the step's surviving events by transaction. */
interface Chain {
  readonly ending: number;
  /** The act's before transaction's last event (the code as sent), if it committed one. */
  readonly before?: number;
  /** The record transaction's last event, if it committed one. */
  readonly record?: number;
}

async function chainOf(operation: string, audits: ReadonlyMap<number, string[]>): Promise<Chain> {
  const rows = await world.db.admin.execute<{ readonly id: string; readonly seq: number }>(
    `select id::text, seq::int as seq from public.audit_events
      where business_id = $1 and (operation_id::text = $2 or id::text = any($3::text[]))`,
    [world.alpha, operation, [...audits.values()].flat()],
  );
  const place = (ids: readonly string[] | undefined): number | undefined => {
    const found = rows.filter((row) => ids?.includes(row.id)).map((row) => Number(row.seq));
    return found.length === 0 ? undefined : Math.max(...found);
  };
  const stepIds = new Set([...audits.values()].flat());
  const ending = rows.filter((row) => !stepIds.has(row.id)).map((row) => Number(row.seq));
  if (ending.length === 0) throw new Error(`the ending ${operation} wrote no audit event`);
  const before = place(audits.get(2));
  const record = place(audits.get(3));
  return {
    ending: Math.min(...ending),
    ...(before === undefined ? {} : { before }),
    ...(record === undefined ? {} : { record }),
  };
}

/**
 * The order, from the stop, the log and the chain. S7 fires after the record
 * transaction returned, so is after by construction (the chain must agree).
 */
export function orderOf(stop: Stop, log: readonly string[], chain: Chain): Order {
  const after = chain.record !== undefined && chain.ending > chain.record;
  if (stop === 'S7') {
    if (!after && chain.record !== undefined)
      throw new Error('S7: the chain puts the ending first');
    return 'after the record transaction committed';
  }
  if (after) return 'after the record transaction committed';
  // Finished while the step could not move on: held at the stop, or blocked on the test's lock.
  const held = log.indexOf('ending done') < log.indexOf('step free');
  if (held && (stop === 'S5' || stop === 'S6')) return 'inside the record transaction';
  if (held && (stop === 'S1' || stop === 'L1')) return "before the admission's commit";
  if (chain.before !== undefined && chain.ending > chain.before) {
    return "between the act's before and the record transaction";
  }
  if (held && stop === 'S2') return "before the admission's commit";
  return "between the admission and the act's before";
}
