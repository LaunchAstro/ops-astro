// SPDX-License-Identifier: AGPL-3.0-only
//
// S0-2 error outbox, the API's half (the Vercel re-plan, section 11 step 2;
// the orchestrator's ruling STEP2-SHAPE). On Vercel an API instance keeps no
// count and reaches no sink: each security signal and each error is appended
// to `ops.api_events` (0047), and the environment's worker counts, raises,
// forwards and clears. A signal's scope is stored as an HMAC under a
// deploy-time key, so the table never holds a business key, subject, address
// or source, and a dictionary of them cannot be run against it; every
// instance holding the same key writes one digest for one scope. An error is
// its bounded event (`errorEvent`), exactly what the sink would have been sent.
// A read's records are stored as marks under the same key (#3999), so two rows
// can be told to hold the same record and neither says which.

import { AsyncLocalStorage } from 'node:async_hooks';
import { createHmac } from 'node:crypto';
import type { ApiEvent, Outbox } from '../../../packages/core-records/src/index.ts';
import { quietKeyOf, scopeOf, type SecuritySignal } from './detect.ts';
import type { ReadKindName } from './read-kinds.ts';
import { errorEvent, type Alerts, type Place } from './sink.ts';

/**
 * `ALERT_SCOPE_KEY`: at least 32 bytes, as lowercase hex (`openssl rand -hex 32`).
 * Every instance of one environment holds the same key, so one scope is one digest.
 */
export function scopeKey(value: string): Uint8Array {
  if (!/^(?:[0-9a-f]{2}){32,}$/u.test(value)) {
    throw new Error('ALERT_SCOPE_KEY is not at least 32 bytes as lowercase hex.');
  }
  return Buffer.from(value, 'hex');
}

const keyed = (key: Uint8Array, text: string) => createHmac('sha256', key).update(text);

/** The most marks one row keeps; the rest of a longer answer is counted by number. */
export const MOST_MARKS = 1000;

/**
 * A record's mark: 64 bits of an HMAC over the business, the kind of read and
 * the record's id. A caller's scope is made of two parts and a mark of four, so
 * neither can spell the other; and two businesses never share a mark.
 */
const markOf = (key: Uint8Array, business: string, what: ReadKindName, id: string): string =>
  keyed(key, JSON.stringify(['record', business, what, id]))
    .digest()
    .readBigInt64BE()
    .toString();

/** A read's signal as its row carries it: its kind, and the marks of its records. */
function marked(key: Uint8Array, signal: SecuritySignal): Pick<ApiEvent, 'read'> {
  if (signal.kind !== 'export') return {};
  const { business, what, records } = signal;
  const marks = records.slice(0, MOST_MARKS).map((id) => markOf(key, business, what, id));
  return { read: { what, marks } };
}

/**
 * What `ops.security_alert_log.scope` holds when this login was the caller an
 * `export-volume` alert was raised for. The alert names nobody; whoever holds
 * the environment's `ALERT_SCOPE_KEY` and may read that log asks about a login
 * they know, by working its value out again (`docs/local/DATA.md`, Security
 * alert log). Without the key a login cannot be guessed from the log.
 */
export function raisedScope(
  key: Uint8Array,
  login: { readonly business: string; readonly provider: string; readonly subject: string },
  what: ReadKindName,
): string {
  const { business, provider, subject } = login;
  const read = { kind: 'export', what, records: [], items: 0 } as const;
  const caller = scopeOf({ ...read, business, who: `${provider}\u0000${subject}` });
  return quietKeyOf({ ...read, business: keyed(key, caller).digest('hex'), who: '' });
}

/** Outbox alerts, and a way to answer once only the events one run raised are in. */
export interface OutboxAlerts extends Alerts {
  /** `run`'s result, once every event raised inside it is in the outbox or dropped. */
  readonly raisedBy: <T>(run: () => Promise<T>) => Promise<T>;
}

export function createOutboxAlerts(
  options: Place & { readonly outbox: Outbox; readonly key: Uint8Array },
): OutboxAlerts {
  const pending = new Set<Promise<void>>();
  // Each run's own events, so a run waits for its own and never for another's.
  const raised = new AsyncLocalStorage<Set<Promise<void>>>();
  function append(event: ApiEvent): Promise<void> {
    const sent = options.outbox.append(event).catch(() => {
      console.error(
        'alerts: the outbox did not take an event; the forwarder heartbeat reports it.',
      );
    });
    pending.add(sent);
    raised.getStore()?.add(sent);
    void sent.finally(() => pending.delete(sent));
    return sent;
  }
  return {
    raisedBy: async (run) => {
      const own = new Set<Promise<void>>();
      const result = await raised.run(own, run);
      await Promise.all(own);
      return result;
    },
    observe: (signal) => {
      const weight = signal.kind === 'export' ? signal.items : 1;
      if (weight < 1) return;
      const scope = keyed(options.key, scopeOf(signal)).digest('hex');
      void append({ kind: signal.kind, scope, weight, ...marked(options.key, signal) });
    },
    fault: async (cause) =>
      await append({ kind: 'error', scope: '', weight: 1, event: errorEvent(cause, options) }),
    settled: async () => void (await Promise.all(pending)),
  };
}
