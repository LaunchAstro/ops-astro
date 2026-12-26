// SPDX-License-Identifier: AGPL-3.0-only
//
// The API's outbox connection (S0-2 error outbox; migration 0047).

import { open, RUNTIME_IDLE_SECONDS, type Connection, type DatabaseOptions } from './database.ts';

/** One row of `ops.api_events` (0047): a security signal, or an error's bounded event. */
export interface ApiEvent {
  readonly kind: string;
  /** A keyed digest of the signal's scope, or empty. */
  readonly scope: string;
  readonly weight: number;
  readonly event?: unknown;
  /** Of a read (20261226010000): its kind, and a keyed mark, a bigint in digits, for each record. */
  readonly read?: { readonly what: string; readonly marks: readonly string[] };
}

/**
 * A connection that can only append to the API's outbox (S0-2 error outbox):
 * two fixed inserts outside `withBusiness`, because a signal or an error often
 * comes before any business is known. The application group may insert that
 * table's six columns and nothing else (0047, 20261226010000), so this handle
 * reads nothing. A read's row alone names the two later columns, so on a
 * database without them every other signal still arrives.
 */
export interface Outbox extends Connection {
  append(event: ApiEvent): Promise<void>;
}

/** One insert per call and no session state, so it closes when idle as the runtime pool does. */
export function connectOutbox(url: string, options: DatabaseOptions = {}): Outbox {
  const { sql, log } = open(url, { idleSeconds: RUNTIME_IDLE_SECONDS, ...options });

  return {
    log,
    async append({ kind, scope, weight, event, read }): Promise<void> {
      if (read !== undefined) {
        await sql.unsafe(
          `insert into ops.api_events (kind, scope, weight, what, records)
             values ($1, $2, $3, $4, $5::text::bigint[])`,
          [kind, scope, weight, read.what, `{${read.marks.join(',')}}`] as never[],
        );
        return;
      }
      const data = event === undefined ? null : JSON.stringify(event);
      await sql.unsafe(
        'insert into ops.api_events (kind, scope, weight, event) values ($1, $2, $3, $4::text::jsonb)',
        [kind, scope, weight, data] as never[],
      );
    },
    async close(): Promise<void> {
      await sql.end();
    },
  };
}
