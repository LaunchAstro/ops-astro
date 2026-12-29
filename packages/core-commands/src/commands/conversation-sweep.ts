// SPDX-License-Identifier: AGPL-3.0-only
//
// The idle sweep over one business's conversations (AW-03): the deterministic
// pass that writes each quiet conversation's wrap-up and purges each body
// whose window has passed.
//
// Each conversation is its own transaction, so a failure is that
// conversation's alone: its write rolls back whole, its body stays, and the
// pass reports it and carries on. A conversation another transaction holds is
// waited on for `lockTimeoutMs` and then reported, never waited on for ever.
// Purge candidates are chosen before this pass writes any wrap-up, so a
// wrap-up is always written at quiet by one pass and a body purged by a later
// one, never both at once. They are wrapped bodies the purge would take now: a
// held one is reported and passed over before the pass's limit, so however many
// are held the pass, or one of the next when it is cut short, reaches the ones
// that are due. An unreadable
// window stops the purge for the whole business and the report says so.
//
// Nothing here schedules the pass or owns its retries: a failure is reported
// to the caller, and raising it as an inbox item is INB-1's.

import { createHash, randomUUID } from 'node:crypto';
import type { Database, TenantQuery } from '../../../core-records/src/index.ts';
import {
  PURGE_OPERATION,
  QUIET_HOURS,
  LONGEST_COMPUTED_WINDOW_DAYS,
  purgeConversation,
  purgeHold,
  windowDays,
  writeWrapUp,
  type PurgeRefusalCode,
  type Wrapped,
} from './conversation-lifecycle.ts';

/** At most this many conversations of each kind in one pass, unless a pass asks for fewer. */
const PASS_LIMIT = 100;
const DEFAULT_LOCK_TIMEOUT_MS = 5_000;

export interface SweepRequest {
  readonly businessId: string;
  /** The code revision the pass runs, recorded on each wrap-up. */
  readonly codeRevision: string;
  readonly lockTimeoutMs?: number;
  /** Fewer than `PASS_LIMIT` of each kind, for a pass a request waits on. */
  readonly limit?: number;
  /** False writes wrap-ups alone: no body is looked at for the purge, and none is deleted. */
  readonly purge?: boolean;
  /** Once aborted, the pass starts no further conversation; the one under way finishes. */
  readonly signal?: AbortSignal;
}

export interface SweepReport {
  readonly wrapped: readonly string[];
  readonly purged: readonly string[];
  readonly held: readonly { readonly conversationId: string; readonly code: PurgeRefusalCode }[];
  readonly failed: readonly {
    readonly conversationId: string;
    readonly stage: 'wrap_up' | 'purge';
  }[];
  /** The look for due bodies failed or ran out of time: only what it had found by then was purged. */
  readonly purgeLookFailed?: boolean;
  /** The business's window could not be read, so nothing of it was purged. */
  readonly windowUnreadable: boolean;
}

interface Candidate {
  readonly id: string;
  readonly last_activity_at: Date;
}

/**
 * The purge's operation identity for one conversation at one last activity,
 * so a pass retried after a lost answer asks for the same purge.
 */
export function sweepPurgeOperationId(conversationId: string, lastActivityAt: Date): string {
  const hex = createHash('sha256')
    .update(`${PURGE_OPERATION}|${conversationId}|${lastActivityAt.toISOString()}`)
    .digest('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

type Held = { readonly conversationId: string; readonly code: PurgeRefusalCode };

/** Quiet conversations without a wrap-up over their last activity, the longest quiet first. */
async function quietOnes(tx: TenantQuery, limit: number): Promise<readonly Candidate[]> {
  return await tx.query<Candidate>(
    `select c.id, c.last_activity_at from conversations c
      where c.business_id = $1 and c.body_purged_at is null
        and c.last_activity_at <= now() - make_interval(hours => $2::int)
        and not exists (
          select 1 from conversation_wrap_ups w
           where w.business_id = c.business_id and w.conversation_id = c.id
             and w.activity_through = c.last_activity_at)
      order by c.last_activity_at, c.id limit $3`,
    [tx.businessId, QUIET_HOURS, limit],
  );
}

/** What the look for due bodies has found so far; it keeps what it holds when the look is cut short. */
interface Due {
  readonly purgeable: Candidate[];
  readonly held: Held[];
  windowUnreadable: boolean;
}

/**
 * The wrapped bodies the purge would take now. Only those quiet for the
 * business's whole window are weighed: a younger one is never due, and
 * weighing each costs several reads.
 *
 * A pass that takes them all begins with the oldest. One that takes a few has
 * little time, and those held by open work stay for as long as it is open, so
 * it begins at a place of its own each time (`start`, among the ids) and goes
 * round from there: none stands in front of the others for good. What it finds
 * goes into `due` as it is found, for the purge judges each again under its lock.
 */
async function lookForDue(
  tx: TenantQuery,
  limit: number,
  start: string | null,
  due: Due,
): Promise<void> {
  // Without a window nothing is purged and the pass reports the gap, whether
  // or not an old body is waiting.
  const window = await windowDays(tx);
  if (window === undefined) {
    due.windowUnreadable = true;
    return;
  }
  // Never due, and past what date arithmetic holds.
  if (window > LONGEST_COMPUTED_WINDOW_DAYS) return;
  const { purgeable, held } = due;
  for (let offset = 0; purgeable.length < limit; offset += PASS_LIMIT) {
    // eslint-disable-next-line no-await-in-loop -- one page, then the next
    const page = await tx.query<Wrapped>(
      `select c.id, c.scope_record_id, c.last_activity_at from conversations c
        where c.business_id = $1 and c.body_purged_at is null
          and c.last_activity_at <= now() - make_interval(days => $2::int)
          and exists (
            select 1 from conversation_wrap_ups w
             where w.business_id = c.business_id and w.conversation_id = c.id
               and w.activity_through = c.last_activity_at)
        order by case when $5::uuid is null then c.last_activity_at end, c.id < $5::uuid, c.id
        limit $3 offset $4`,
      [tx.businessId, window, PASS_LIMIT, offset, start],
    );
    for (const wrapped of page) {
      if (purgeable.length === limit) break;
      // eslint-disable-next-line no-await-in-loop -- one conversation, in turn
      const code = await purgeHold(tx, wrapped, window);
      if (code === undefined) purgeable.push(wrapped);
      else held.push({ conversationId: wrapped.id, code });
    }
    if (page.length < PASS_LIMIT) break;
  }
}

async function boundedWait(tx: TenantQuery, lockTimeoutMs: number): Promise<void> {
  await tx.query(`select set_config('lock_timeout', $1, true)`, [
    `${String(Math.max(1, Math.trunc(lockTimeoutMs)))}ms`,
  ]);
}

/** One pass over one business. */
// oxlint-disable-next-line max-lines-per-function -- one pass in its order: look, wrap up, purge
export async function sweepConversations(
  database: Database,
  request: SweepRequest,
): Promise<SweepReport> {
  const { businessId, codeRevision } = request;
  const lockTimeoutMs = request.lockTimeoutMs ?? DEFAULT_LOCK_TIMEOUT_MS;
  const limit = Math.min(PASS_LIMIT, Math.max(1, Math.trunc(request.limit ?? PASS_LIMIT)));
  const quiet = await database.withBusiness(businessId, async (tx) => await quietOnes(tx, limit));
  // Looked for before any wrap-up of this pass is written, in a transaction of
  // its own: a look that is cut short hands on what it found and holds up no wrap-up.
  const due: Due = { purgeable: [], held: [], windowUnreadable: false };
  let purgeLookFailed = false;
  if (request.purge !== false) {
    try {
      const start = request.limit === undefined ? null : randomUUID();
      await database.withBusiness(
        businessId,
        async (tx) => await lookForDue(tx, limit, start, due),
      );
    } catch {
      purgeLookFailed = true;
    }
  }
  const wrapped: string[] = [];
  const purged: string[] = [];
  const held: Held[] = [...due.held];
  const failed: { conversationId: string; stage: 'wrap_up' | 'purge' }[] = [];
  for (const { id } of quiet) {
    if (request.signal?.aborted === true) break;
    try {
      // eslint-disable-next-line no-await-in-loop -- one conversation, one transaction, in turn
      const outcome = await database.withBusiness(businessId, async (tx) => {
        await boundedWait(tx, lockTimeoutMs);
        return await writeWrapUp(tx, { conversationId: id, codeRevision });
      });
      if (outcome.ok && outcome.written) wrapped.push(id);
    } catch {
      failed.push({ conversationId: id, stage: 'wrap_up' });
    }
  }
  if (due.windowUnreadable) return { wrapped, purged, held, failed, windowUnreadable: true };
  for (const { id, last_activity_at: lastActivityAt } of due.purgeable) {
    if (request.signal?.aborted === true) break;
    const operationId = sweepPurgeOperationId(id, lastActivityAt);
    let outcome;
    try {
      // eslint-disable-next-line no-await-in-loop -- one conversation, one transaction, in turn
      outcome = await database.withBusiness(businessId, async (tx) => {
        await boundedWait(tx, lockTimeoutMs);
        return await purgeConversation(tx, { conversationId: id, operationId });
      });
    } catch {
      failed.push({ conversationId: id, stage: 'purge' });
      continue;
    }
    if (outcome.ok) {
      if (!outcome.replayed) purged.push(id);
    } else if (outcome.code === 'WINDOW_UNREADABLE') {
      return { wrapped, purged, held, failed, windowUnreadable: true };
    } else if (outcome.code !== 'NOT_FOUND') {
      held.push({ conversationId: id, code: outcome.code });
    }
  }
  const looked = purgeLookFailed ? { purgeLookFailed } : {};
  return { wrapped, purged, held, failed, windowUnreadable: false, ...looked };
}
