// SPDX-License-Identifier: AGPL-3.0-only
//
// The renewal world's kept rows, as the database holds them (`renewal-world.ts`):
// a session's row with its refresh token opened under the run's key, its idle
// time put back, and whether its provider session is ended.

import { sealer, world } from './renewal-world.ts';

export interface KeptRow {
  readonly adopted: boolean;
  readonly refresh_sealed: string;
  readonly access_sealed: string;
  readonly current_digest: string;
  readonly previous_digest: string | null;
  readonly idle_ends_at: number;
}

/**
 * The session's kept row, as the database holds it, with its refresh token
 * opened under the run's key (`refresh_token`), or undefined.
 */
export async function rowOf(
  sessionId: string,
): Promise<(KeptRow & { readonly refresh_token: string | undefined }) | undefined> {
  const [row] = await world.db.admin.execute<KeptRow>(
    `select adopted, refresh_sealed, access_sealed, current_digest, previous_digest,
            extract(epoch from active_at + interval '8 hours')::float8 as idle_ends_at
       from ops.session_renewals where session_id = $1::uuid`,
    [sessionId],
  );
  return row === undefined
    ? undefined
    : { ...row, refresh_token: sealer.open(row.refresh_sealed, sessionId, 'refresh') };
}

/** The session's latest input put `seconds` back, as if nobody had used it since. */
export async function idleFor(sessionId: string, seconds: number): Promise<void> {
  await world.db.admin.execute(
    `update ops.session_renewals set active_at = clock_timestamp() - make_interval(secs => $2)
      where session_id = $1::uuid`,
    [sessionId, seconds],
  );
}

/** Whether the provider session is ended installation-wide (0061). */
export async function ended(sessionId: string): Promise<boolean> {
  const rows = await world.db.admin.execute<{ readonly n: number }>(
    'select count(*)::int as n from ops.ended_provider_sessions where session_id = $1::uuid',
    [sessionId],
  );
  return (rows[0]?.n ?? 0) > 0;
}
