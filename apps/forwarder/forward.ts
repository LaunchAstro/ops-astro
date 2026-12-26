// SPDX-License-Identifier: AGPL-3.0-only
//
// The outbox forwarder (S0-2 error outbox, the forwarder's half; the Vercel
// re-plan, section 11 step 2; the orchestrator's ruling STEP2-SHAPE). The API
// instances keep no count and reach no sink: they append to `ops.api_events`
// (0047). This process runs beside the worker on the environment's machine,
// on a login that is a member of `ops_astro_forwarder` alone, and takes that
// role in its own transaction, under one lock whichever forwarder runs. The
// counts are the table's rows, never one process's memory. Each pass:
// - drops rows older than the retention window (longer than every rule's)
//   uncounted and raises one `signals-dropped` alert for them, so a stopped
//   forwarder leaves a bounded table once it runs again;
// - reads every row left, in order: sends each error rebuilt from its
//   allowlist (`rebuiltError`) under an id fixed by its row, and counts the
//   signals under the detector's own rules, each row's time the clock and its
//   keyed digest the scope;
// - keeps each alert raised, its sink id fixed then (0048), logs its kind and
//   time for the operations view (0069) and, of a read, a digest of the caller
//   and the kind of read for the quiet time (20261226010000), and deletes the
//   errors sent, the signals an alert counted and the signals past their rule's
//   window; a send that fails rolls the pass back;
// - then sends the kept alerts, each deleted only once the sink took it, so a
//   retry after a lost answer sends the same id whatever commits later;
// - pings its heartbeat once that has committed, and fails if the ping did.
// It is its own app, not `apps/worker`: the worker is a client of the API and
// never connects (`worker-holds-no-database`).

import { createHash } from 'node:crypto';
import { advisoryLock, type AdminConnection } from '../../packages/core-records/src/index.ts';
import type { Where } from '../api/alerts/catalogue.ts';
import {
  createDetector,
  quietKeyOf,
  RULES,
  tallyKeyOf,
  type SecuritySignal,
} from '../api/alerts/detect.ts';
import { isReadKind } from '../api/alerts/read-kinds.ts';
import { alertEvent, rebuiltError, type Transport } from '../api/alerts/sink.ts';
import { keepRaised, quietSince, type Execute, type Kept, type Raised } from './raised.ts';

/**
 * Rows older than this are dropped uncounted: the longest rule's window (read
 * volume) and a quarter of an hour more. A pass clears each signal once it is past
 * its rule's window, so only a forwarder that ran no pass in that quarter hour
 * leaves a row for the sweep.
 */
export const WINDOW_MS: number =
  Math.max(...Object.values(RULES).map((rule) => rule.windowMs)) + 15 * 60_000;
const BATCH = 500;

export interface ForwarderOptions {
  /** A login that is a member of `ops_astro_forwarder` and nothing else. */
  readonly database: AdminConnection;
  readonly send: Transport;
  readonly where: Where;
  /** The checkout it runs from: an error's frame must name a file in it. */
  readonly root: string;
  readonly release?: string;
  /** The watcher's heartbeat, pinged after a pass that completed. */
  readonly heartbeat?: () => Promise<unknown>;
}

interface Row {
  readonly id: string;
  readonly kind: string;
  readonly scope: string;
  readonly weight: number;
  readonly event: unknown;
  /** A read's kind and its records' marks; null for every other signal and from an older API. */
  readonly what: string | null;
  readonly marks: readonly string[] | null;
  readonly at: Date;
  /** `at` to the microsecond, the replay's place: a Date keeps milliseconds only. */
  readonly at_key: string;
}

/**
 * A row as the detector's signal: the keyed digest stands where the scope's parts
 * stood. A read without a kind this version knows is none: it cannot say which
 * records it held, and by their number an open page would raise the alert all day.
 */
function signalOf({ kind, scope, weight, what, marks }: Row): SecuritySignal | undefined {
  switch (kind) {
    case 'sign-in-failed':
    case 'cross-scope-refusal':
      return { kind, business: scope, person: '' };
    case 'password-refused':
      return { kind, slot: scope };
    case 'webhook-signature-failed':
      return { kind, business: scope, source: '' };
    case 'export':
      if (!isReadKind(what)) return undefined;
      return { kind, business: scope, who: '', what, records: marks ?? [], items: weight };
    case 'authority-changed':
      return { kind, business: scope };
    case 'secret-scan-failed':
    case 'login-in-two-businesses':
    case 'renewal-cookie-replayed':
      return { kind };
    default:
      return undefined;
  }
}

/** An event's id at the sink, fixed by what it stands for: a retry after a lost answer reuses it. */
const fixedId = (...parts: readonly string[]): string =>
  createHash('sha256').update(parts.join('\u0001')).digest('hex').slice(0, 32);
const rowId = (row: Row): string => fixedId(row.id, row.at.toISOString());

/** What one pass found: the alerts raised, and the ids of the rows to clear, exactly. */
interface Found {
  readonly raised: Raised[];
  readonly spent: string[];
}

/**
 * Counts one row after another as the live detector counts its signals, each
 * row's time the clock. Clears the rows an alert counted, and those past their
 * rule's window at `now`, the database's own clock.
 */
function counting(now: number, quiet: ReadonlyMap<string, number>, { raised, spent }: Found) {
  const held = new Map<string, Row[]>();
  let clock = 0;
  let current: { readonly row: Row; readonly signal: SecuritySignal } | undefined;
  const detector = createDetector(
    (kind) => {
      if (current === undefined) return;
      const { row, signal } = current;
      const key = tallyKeyOf(signal);
      const scope = signal.kind === 'export' ? quietKeyOf(signal) : null;
      raised.push({ kind, id: fixedId(kind, rowId(row)), scope });
      spent.push(...(held.get(key) ?? []).map((one) => one.id));
      held.delete(key);
    },
    // Every row is held already (`held`): the live detector's scope cap would
    // only drop counts the table still has.
    // An alert is noted at the pass's time, as the log keeps it: a backlog raises one.
    { now: () => clock, scopes: Number.POSITIVE_INFINITY, raised: quiet, raisedAt: () => now },
  );
  return (row: Row, signal: SecuritySignal): void => {
    const window = RULES[signal.kind].windowMs;
    const key = tallyKeyOf(signal);
    const inWindow = (held.get(key) ?? []).filter(
      (r) => row.at.getTime() - r.at.getTime() < window,
    );
    held.set(key, [...inWindow, row]);
    if (now - row.at.getTime() >= window) spent.push(row.id);
    clock = row.at.getTime();
    current = { row, signal };
    detector.observe(signal);
  };
}

/**
 * Every row left, in order: each error sent, each signal counted. `kindless` is
 * how many reads came without a kind this version knows: they count for
 * nothing, and are cleared past the window as any read is.
 */
async function replay(execute: Execute, options: ForwarderOptions, now: number, found: Found) {
  const { spent } = found;
  const count = counting(now, await quietSince(execute), found);
  let handled = 0;
  let kindless = 0;
  for (let after = { at: '-infinity', id: '0' }; ;) {
    // oxlint-disable-next-line no-await-in-loop -- one batch after another
    const rows = await batchAfter(execute, after);
    handled += rows.length;
    for (const row of rows) {
      if (row.kind === 'error') {
        // oxlint-disable-next-line no-await-in-loop -- one error at a time, inside the pass
        await options.send(rebuiltError(row.event, options, rowId(row)));
        spent.push(row.id);
        continue;
      }
      const signal = signalOf(row);
      if (signal !== undefined) count(row, signal);
      else if (row.kind === 'export') {
        kindless += 1;
        if (now - row.at.getTime() >= RULES.export.windowMs) spent.push(row.id);
      }
    }
    const last = rows.at(-1);
    if (last === undefined || rows.length < BATCH) break;
    after = { at: last.at_key, id: last.id };
  }
  return { handled, kindless };
}

/**
 * One page of the replay: the rows after `$1, $2`, in time order across every
 * page, so the replay's clock never runs backwards. The index on `(at, id)`
 * is this order, so a page reads on from the last one, never sorting the table.
 */
export const REPLAY_PAGE = `select id, kind, scope, weight, event, what,
         to_json(records::text[]) as marks, at, at::text as at_key
    from ops.api_events
   where (at, id) > ($1::text::timestamptz, $2::bigint) order by at, id limit $3`;

async function batchAfter(execute: Execute, after: { readonly at: string; readonly id: string }) {
  return await execute<Row>(REPLAY_PAGE, [after.at, after.id, BATCH]);
}

/** Every alert kept, in the order raised; each leaves only once the sink took it. */
async function deliver(execute: Execute, options: ForwarderOptions): Promise<void> {
  await execute('set local role ops_astro_forwarder');
  await advisoryLock({ query: execute }, 'ops.api_events forwarder');
  const kept = await execute<Kept>('select id, kind from ops.api_alerts order by seq');
  for (const { kind, id } of kept) {
    // oxlint-disable-next-line no-await-in-loop -- in the order raised
    await options.send(alertEvent(kind, options.where, options.release, id));
  }
  await execute('delete from ops.api_alerts where id = any($1::text[])', [kept.map((a) => a.id)]);
}

const KINDLESS =
  'forwarder: reads arrive without a kind this version knows, from an API of another version; they are not counted.';

export function createForwarder(options: ForwarderOptions): {
  readonly once: () => Promise<{ handled: number; dropped: number }>;
} {
  let toldOfKindless = false;
  const pass = async (execute: Execute) => {
    await execute('set local role ops_astro_forwarder');
    await advisoryLock({ query: execute }, 'ops.api_events forwarder');
    const [stale] = await execute<{ dropped: number; last: string | null; now: Date }>(
      `with gone as (delete from ops.api_events where at < now() - make_interval(secs => $1)
         returning id) select count(*)::int as dropped, max(id)::text as last, now() from gone`,
      [WINDOW_MS / 1000],
    );
    const dropped = stale?.dropped ?? 0;
    const found: Found = { raised: [], spent: [] };
    if (dropped > 0) {
      const id = fixedId('dropped', stale!.last!);
      found.raised.push({ kind: 'signals-dropped', id, scope: null });
    }
    const now = stale?.now.getTime() ?? Date.now();
    const { handled, kindless } = await replay(execute, options, now, found);
    if (kindless > 0 && !toldOfKindless) console.error(KINDLESS);
    toldOfKindless ||= kindless > 0;
    await keepRaised(execute, found.raised);
    await execute('delete from ops.api_events where id = any($1::bigint[])', [found.spent]);
    await execute(
      `delete from ops.security_alert_log where at < clock_timestamp() - interval '90 days'`,
    );
    return { handled, dropped };
  };

  async function once(): Promise<{ handled: number; dropped: number }> {
    const done = await options.database.transaction(pass);
    await options.database.transaction(async (execute) => await deliver(execute, options));
    const beat = await options.heartbeat?.();
    // Only a ping the watcher took completes a pass: failed, refused or not set is silence.
    // `not due` is a paced pass inside its wait (OPS_HEARTBEAT_EVERY_MS): complete, no ping.
    if (beat !== undefined && beat !== 'sent' && beat !== 'not due') {
      throw new Error(`the heartbeat was ${String(beat)}`);
    }
    return done;
  }

  return { once };
}
