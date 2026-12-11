// SPDX-License-Identifier: AGPL-3.0-only
//
// The rows a renewable browser session keeps
// (20261210192107_session_renewals.sql): the provider's live refresh token for
// the session, the access tokens the browser's cookie may hold, and the latest
// input the page reported. Both tokens are kept sealed (`renewal-sealing.ts`):
// the writers here seal them, and only the renewal opens them.
//
// Every change to a session's tokens (a renewal, a factor verify, the trade)
// takes the session's renewal key first (`holdRenewal`), so the provider's
// rotations and their records are made in one order. It is not an ending key:
// an ending never waits for a renewal, and a token a renewal mints while an
// ending commits is refused at every door (`ops.session_refusal`). A renewal
// that ends a session (idle, given back, a refused refresh token) and the idle
// sweep take the session-ending keys after it, as every ending does
// (`ending-keys.ts`), so a write's last ask of the session is waited for.

import { createHash } from 'node:crypto';
import { advisoryLock, type TenantQuery } from '../tenancy/database.ts';
import { holdEnding } from './ending-keys.ts';
import type { RenewalSealer } from './renewal-sealing.ts';
import { END_PROVIDER_SESSIONS } from './sessions.ts';
import { SESSION_IDLE_SECONDS } from './verified-subject.ts';

/** A token's or subject's sha256, as the row and the SQL keep it. */
export const digestOf = (value: string): string =>
  createHash('sha256').update(value, 'utf8').digest('hex');

export interface Renewal {
  readonly sessionId: string;
  readonly subjectDigest: string;
  /** The provider's live refresh token, sealed (`RenewalSealer.open` with `'refresh'`). */
  readonly refreshSealed: string;
  /** The cookie's current access token, sealed (`RenewalSealer.open` with `'access'`). */
  readonly accessSealed: string;
  readonly currentDigest: string;
  readonly previousDigest: string | null;
  readonly pendingDigest: string | null;
  /** The token before the current one is handed the current one; after a step-up's trade it never renews. */
  readonly handsOver: boolean;
  readonly adopted: boolean;
  /** When the idle limit ends the session, in whole seconds, by the database's clock. */
  readonly idleEndsAt: number;
  /** The idle limit has passed. */
  readonly idle: boolean;
}

/** How long a writer waits for a session's renewal key before it gives up. */
const HOLD_TIMEOUT = '5s';

/** The longest access token and refresh token the row holds (its checks). */
const MAX_ACCESS = 8192;
const MAX_REFRESH = 512;

/** Whether the tokens fit the row, counted in bytes as their sealed columns are sized. */
const fits = (access: string, refresh = ''): boolean =>
  Buffer.byteLength(access) <= MAX_ACCESS && Buffer.byteLength(refresh) <= MAX_REFRESH;

/** How long a code step's kept token waits for the trade to adopt it. */
const UNADOPTED_SECONDS = 60 * 60;

/**
 * Take the session's renewal key and read its row, if there is one. Waits at
 * most `HOLD_TIMEOUT`; anything read after reads the clock after the wait.
 */
export async function holdRenewal(
  tx: TenantQuery,
  sessionId: string,
): Promise<Renewal | undefined> {
  await tx.query(`set local lock_timeout = '${HOLD_TIMEOUT}'`);
  await advisoryLock(tx, `session-renewal:${sessionId.toLowerCase()}`);
  const [row] = await tx.query<{
    readonly session_id: string;
    readonly subject_digest: string;
    readonly refresh_sealed: string;
    readonly access_sealed: string;
    readonly current_digest: string;
    readonly previous_digest: string | null;
    readonly pending_digest: string | null;
    readonly hands_over: boolean;
    readonly adopted: boolean;
    readonly idle_ends_at: number;
    readonly idle: boolean;
  }>(
    `select session_id::text, subject_digest, refresh_sealed, access_sealed, current_digest,
            previous_digest, pending_digest, hands_over, adopted,
            floor(extract(epoch from active_at + make_interval(secs => $2)))::float8
              as idle_ends_at,
            active_at + make_interval(secs => $2) <= clock_timestamp() as idle
       from ops.session_renewals where session_id = $1::uuid`,
    [sessionId, SESSION_IDLE_SECONDS],
  );
  return row === undefined
    ? undefined
    : {
        sessionId: row.session_id,
        subjectDigest: row.subject_digest,
        refreshSealed: row.refresh_sealed,
        accessSealed: row.access_sealed,
        currentDigest: row.current_digest,
        previousDigest: row.previous_digest,
        pendingDigest: row.pending_digest,
        handsOver: row.hands_over,
        adopted: row.adopted,
        idleEndsAt: row.idle_ends_at,
        idle: row.idle,
      };
}

/**
 * Keep a code step's tokens for the trade to come (un-adopted, judged by
 * nothing), or a factor verify's for a kept session: the provider swapped the
 * session's refresh token, so the kept one is replaced whatever the act then
 * records. A kept session's new access token is pending until the page trades it.
 */
export async function keepVerified(
  tx: TenantQuery,
  sessionId: string,
  subject: string,
  minted: { readonly accessToken: string; readonly refreshToken: string },
  sealer: RenewalSealer,
): Promise<void> {
  await sweep(tx);
  if (!fits(minted.accessToken, minted.refreshToken)) return;
  const access = digestOf(minted.accessToken);
  await tx.query(
    `insert into ops.session_renewals
       (session_id, subject_digest, refresh_sealed, access_sealed, current_digest)
     values ($1::uuid, $2, $3, $4, $5)
     on conflict (session_id) do update
       set refresh_sealed = excluded.refresh_sealed,
           pending_digest = case when ops.session_renewals.adopted then excluded.current_digest end,
           access_sealed = case when ops.session_renewals.adopted
                                then ops.session_renewals.access_sealed
                                else excluded.access_sealed end,
           current_digest = case when ops.session_renewals.adopted
                                 then ops.session_renewals.current_digest
                                 else excluded.current_digest end
     where ops.session_renewals.subject_digest = excluded.subject_digest`,
    [
      sessionId,
      digestOf(subject),
      sealer.seal(minted.refreshToken, sessionId, 'refresh'),
      sealer.seal(minted.accessToken, sessionId, 'access'),
      access,
    ],
  );
}

/**
 * The page's trade asked to renew (`adopt`): the bearer it traded becomes the
 * cookie's token. A kept session's bearer must be its current or pending one;
 * a pending one is never handed to the token it replaced, which never renews
 * again (a step-up's token goes only to the cookie that gave the code). With no row, the no-code sign-in's own refresh token starts one. Answers the row adopted, or
 * nothing when there is nothing to renew with.
 */
export async function adopt(
  tx: TenantQuery,
  sessionId: string,
  subject: string,
  bearer: string,
  refreshToken: string | undefined,
  sealer: RenewalSealer,
): Promise<Renewal | undefined> {
  // A token or refresh token past what the row holds is not kept: today's cookie.
  if (!fits(bearer, refreshToken)) return undefined;
  const held = await holdRenewal(tx, sessionId);
  const digest = digestOf(bearer);
  if (held === undefined) {
    if (refreshToken === undefined) return undefined;
    await sweep(tx);
    await tx.query(
      `insert into ops.session_renewals
         (session_id, subject_digest, refresh_sealed, access_sealed, current_digest, adopted)
       values ($1::uuid, $2, $3, $4, $5, true)`,
      [
        sessionId,
        digestOf(subject),
        sealer.seal(refreshToken, sessionId, 'refresh'),
        sealer.seal(bearer, sessionId, 'access'),
        digest,
      ],
    );
    return await holdRenewal(tx, sessionId);
  }
  if (held.subjectDigest !== digestOf(subject)) return undefined;
  if (held.currentDigest !== digest && held.pendingDigest !== digest) return undefined;
  await tx.query(
    `update ops.session_renewals
        set adopted = true, access_sealed = $2, current_digest = $3,
            previous_digest = case when current_digest = $3 then previous_digest
                                   else current_digest end,
            hands_over = current_digest = $3 and hands_over,
            pending_digest = null,
            active_at = case when adopted then active_at else clock_timestamp() end
      where session_id = $1::uuid`,
    [sessionId, sealer.seal(bearer, sessionId, 'access'), digest],
  );
  return await holdRenewal(tx, sessionId);
}

/**
 * A renewal's rotation: the provider's new tokens replace the current, which
 * becomes previous. `handsOver` false when the new token's second factor is
 * newer than the cookie's: the pair is kept for the session, and the cookie
 * that asked never renews again (no renewal raises a cookie's assurance). A
 * step-up's pending token stays for the page's trade.
 */
export async function rotate(
  tx: TenantQuery,
  sessionId: string,
  minted: { readonly accessToken: string; readonly refreshToken: string },
  sealer: RenewalSealer,
  handsOver: boolean,
): Promise<void> {
  await tx.query(
    `update ops.session_renewals
        set refresh_sealed = $2, previous_digest = current_digest,
            access_sealed = $3, current_digest = $4, hands_over = $5
      where session_id = $1::uuid`,
    [
      sessionId,
      sealer.seal(minted.refreshToken, sessionId, 'refresh'),
      sealer.seal(minted.accessToken, sessionId, 'access'),
      digestOf(minted.accessToken),
      handsOver,
    ],
  );
}

/**
 * The page's input, `secondsAgo` before now by the database's clock: the
 * latest only, never later than now, never earlier than the one kept.
 */
export async function recordInput(
  tx: TenantQuery,
  sessionId: string,
  secondsAgo: number,
): Promise<void> {
  await tx.query(
    `update ops.session_renewals
        set active_at = greatest(active_at, clock_timestamp() - make_interval(secs => $2))
      where session_id = $1::uuid`,
    [sessionId, Math.max(0, secondsAgo)],
  );
}

/**
 * End the session for good (idle, given back, or the provider refused its
 * token) and forget its row: the session's ending keys first, so a write's
 * last ask of it is waited for, then the row, then the ending. The sweep takes
 * the same keys before the same rows, so the two never wait on each other.
 */
export async function endRenewal(tx: TenantQuery, sessionId: string): Promise<void> {
  await holdEnding(tx, undefined, [sessionId]);
  await tx.query('delete from ops.session_renewals where session_id = $1::uuid', [sessionId]);
  await tx.query(END_PROVIDER_SESSIONS, [[sessionId]]);
}

/** Forget a row whose session ended elsewhere: its ending is already kept. */
export async function forgetRenewal(tx: TenantQuery, sessionId: string): Promise<void> {
  await tx.query('delete from ops.session_renewals where session_id = $1::uuid', [sessionId]);
}

/**
 * Rows past their use, on each insert: an adopted session idle past the limit
 * is ended for good, and a code step's token no trade adopted within the hour
 * is dropped.
 */
async function sweep(tx: TenantQuery): Promise<void> {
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
          returning session_id)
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
