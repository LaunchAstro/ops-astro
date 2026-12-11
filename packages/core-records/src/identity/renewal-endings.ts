// SPDX-License-Identifier: AGPL-3.0-only
//
// How a renewable session's ending is kept (`ops.session_renewals`,
// `renewals.ts`). The sweep, on each insert of a row, ends every adopted
// session idle past the limit and drops a code step's token no trade adopted
// within the hour. An idle end, the sweep's or the renewal's own
// (`endRenewal(..., 'idle')`), is also kept as one (`ops.idle_ended_sessions`),
// so a renewal that finds the row gone answers `AUTH_SESSION_IDLE` for it and
// `AUTH_SESSION_EXPIRED` for every other ending: the page keeps the person's
// unsaved drafts at the idle end alone.

import { refuseCommand, type CommandRefusal } from '../register.ts';
import type { TenantQuery } from '../tenancy/database.ts';
import { holdEnding } from './ending-keys.ts';
import { SESSION_IDLE_SECONDS } from './verified-subject.ts';

/** How long a code step's kept token waits for the trade to adopt it. */
const UNADOPTED_SECONDS = 60 * 60;

/** Keep the sessions (`$1`, ids) as ended at their idle end. */
export const KEEP_IDLE_ENDS = `insert into ops.idle_ended_sessions (session_id)
  select unnest($1::uuid[]) order by 1
  on conflict (session_id) do nothing`;

/** Whether the session ended at its idle end, as `endRenewal` and the sweep keep it. */
export async function endedIdle(tx: TenantQuery, sessionId: string): Promise<boolean> {
  const rows = await tx.query<{ readonly session_id: string }>(
    'select session_id::text from ops.idle_ended_sessions where session_id = $1::uuid',
    [sessionId],
  );
  return rows.length > 0;
}

/** The renewal's refusal of a session that ended at its idle end, and of no other. */
export const idleEnded = (): CommandRefusal => refuseCommand('AUTH_SESSION_IDLE', [], IDLE_FIXES);
const IDLE_FIXES = [
  'The session ended after 8 hours with no input. Sign in again to continue.',
  'Nothing was changed by this call.',
] as const;

/**
 * Rows past their use, on each insert: an adopted session idle past the limit
 * is ended for good, and a code step's token no trade adopted within the hour
 * is dropped.
 */
export async function sweep(tx: TenantQuery): Promise<void> {
  const idle = await tx.query<{ readonly session_id: string }>(
    `select session_id::text from ops.session_renewals
      where adopted and active_at + make_interval(secs => $1) <= clock_timestamp()
      order by session_id`,
    [SESSION_IDLE_SECONDS],
  );
  if (idle.length > 0) {
    const ids = idle.map((row) => row.session_id);
    // Each one's ending keys first; a row used again while they were awaited stays.
    await holdEnding(tx, undefined, ids);
    await tx.query(
      `with idle as (
         delete from ops.session_renewals
          where session_id = any ($2::uuid[]) and adopted
            and active_at + make_interval(secs => $1) <= clock_timestamp()
          returning session_id),
       kept as (
         insert into ops.idle_ended_sessions (session_id)
         select session_id from idle order by session_id
         on conflict (session_id) do nothing)
       insert into ops.ended_provider_sessions (session_id)
       select session_id from idle order by session_id
       on conflict (session_id) do nothing`,
      [SESSION_IDLE_SECONDS, ids],
    );
  }
  await tx.query(
    `delete from ops.session_renewals
      where not adopted and created_at + make_interval(secs => $1) <= clock_timestamp()`,
    [UNADOPTED_SECONDS],
  );
}
