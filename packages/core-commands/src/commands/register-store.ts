// SPDX-License-Identifier: AGPL-3.0-only
//
// The repeat-request register: the `operations` table, and the shape of an
// identity.
//
// One row is one attempt at one operation identity, written whether the
// attempt applied or was refused. That is what makes T1-N2 hold across a
// refused first attempt: the same identity arriving with a *different*
// payload has something to be compared against. A refusal is a result, it is
// recorded, and it replays.
//
// The durable handle lives here too, beside the row that stores it. A replay
// returns the stored result exactly, so the two have to agree about its shape:
// everything in it is a string, a number or null, and it survives the round
// trip through `jsonb` unchanged.

import { randomUUID } from 'node:crypto';
import { AffectedSetChanged, type AppliedEffect } from '../../../core-runtime/src/index.ts';
import type { TenantQuery } from '../../../core-records/src/index.ts';
import { isCommandRefusal, type CommandRefusal } from './refusal.ts';
import { storable } from './audit.ts';
import { effectOperationId, type CommandName } from '../../../core-wire/src/index.ts';

/** What a caller gets when a command applies: a durable handle, never a record. */
export interface CommandHandle {
  readonly command: CommandName;
  readonly recordId: string | null;
  readonly revision: number | null;
  readonly detail: Readonly<Record<string, unknown>>;
}

export type CommandResult = CommandHandle | CommandRefusal;

// Eight to two hundred characters from a bounded alphabet, matching the check
// constraint on `operations.operation_id`. Short enough to type, long enough
// that a client cannot collide by accident on a counter starting at one.
export const OPERATION_ID: RegExp = /^[A-Za-z0-9][A-Za-z0-9._:-]{7,199}$/u;

export interface RegisteredAttempt {
  readonly command: string;
  readonly payload_digest: string;
  readonly outcome: 'applied' | 'refused';
  readonly result: Readonly<Record<string, unknown>>;
}

/**
 * The attempt this actor made under this identity, if any.
 *
 * Scoped to the actor and not to the business. The register is read before
 * authority is checked — a replay must not do the work again — so a
 * business-wide identity would let anyone who could name another caller's
 * identity be handed that caller's result: a member with no grant at all,
 * presenting a colleague's `operation_id` and the same payload, would receive
 * the colleague's handle.
 */
export async function lookupAttempt(
  tx: TenantQuery,
  actorId: string,
  operationId: string,
): Promise<RegisteredAttempt | undefined> {
  const rows = await tx.query<RegisteredAttempt>(
    `select command, payload_digest, outcome, result from operations
      where business_id = $1 and actor_id = $2 and operation_id = $3`,
    [tx.businessId, actorId, operationId],
  );
  return rows[0];
}

/**
 * Did the attempt's effect happen? The register answers: the comment `actorId`
 * applied under the identity derived from the attempt (T2c2), or nothing. A
 * refused attempt under that identity is not an effect.
 */
export async function lookupEffect(
  tx: TenantQuery,
  actorId: string,
  attemptId: string,
): Promise<AppliedEffect | undefined> {
  const operationId = effectOperationId(attemptId);
  const rows = await tx.query<{ readonly task_id: string; readonly comment_id: string | null }>(
    `select record_id as task_id, result -> 'detail' ->> 'commentId' as comment_id
       from operations
      where business_id = $1 and actor_id = $2 and operation_id = $3
        and command = 'task.comment' and outcome = 'applied'`,
    [tx.businessId, actorId, operationId],
  );
  const row = rows[0];
  if (row === undefined || row.comment_id === null) return undefined;
  return { operationId, taskId: row.task_id, commentId: row.comment_id };
}

/** Record the attempt, whatever it came to. There is no update path. */
export async function registerAttempt(
  tx: TenantQuery,
  attempt: {
    readonly operationId: string;
    readonly command: CommandName;
    readonly actorId: string;
    readonly digest: string;
    readonly result: CommandHandle | CommandRefusal;
    readonly recordId: string | null;
  },
): Promise<void> {
  const { result } = attempt;
  await tx.query(
    `insert into operations
       (business_id, id, operation_id, command, actor_id, payload_digest, outcome, result,
        record_id, revision)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9::uuid, $10)`,
    [
      tx.businessId,
      randomUUID(),
      attempt.operationId,
      attempt.command,
      attempt.actorId,
      attempt.digest,
      isCommandRefusal(result) ? 'refused' : 'applied',
      // A refusal's names can echo a key the caller sent, and this column is
      // jsonb: stored by construction for every writer, person and agent.
      storable(result),
      attempt.recordId,
      isCommandRefusal(result) ? null : result.revision,
    ],
  );
}

/**
 * What a caller can lose a race on while still asking the right question, each
 * named rather than "any unique violation" or "any error".
 *
 * Two unique claims, and one rollback. `record_unique_values_claim_idx` is a
 * counted `key` two creates picked at once. `operations_identity_key` is two
 * callers presenting one identity at once, the backstop behind `enter`'s
 * door. `questionnaire_submissions_operation_key` is the same identity met one
 * insert earlier, at a brand voice submission: the retry finds the first
 * caller's register row and replays it, as it would at the register.
 * `record_external_ids_source_key` is one Xero contact set on two
 * clients at once: the retry meets the holder and is refused in plain words
 * (#2643). A deadlock victim (40P01) was
 * rolled back whole by the server, so it has written nothing and the retry
 * asks again from the start, as the contract's roll-back-and-rediscover rule
 * asks (TRANSACTION-CONTRACT.md, lock order). `AffectedSetChanged` is a
 * cancellation or revocation whose discovered set grew under its locks (a
 * pickup committed a lease in between), so it rolled back, writing nothing,
 * rather than extend its lock set; the retry discovers again and takes the
 * right locks (TRANSACTION-CONTRACT TC11: a concurrent schedule is not an
 * infrastructure failure). Anything else — a unique field a later part adds,
 * say — is a fault that should surface as one rather than be retried into a
 * second failure, which is what a blanket retry on 23505 did before a review
 * pointed it out.
 */
const RETRYABLE_CONSTRAINTS: ReadonlySet<string> = new Set([
  'record_unique_values_claim_idx',
  'operations_identity_key',
  'questionnaire_submissions_operation_key',
  'record_external_ids_source_key',
]);

export function isRetryableViolation(cause: unknown): boolean {
  if (cause instanceof AffectedSetChanged) return true;
  if (typeof cause !== 'object' || cause === null) return false;
  const error = cause as { readonly code?: unknown; readonly constraint_name?: unknown };
  if (error.code === '40P01') return true;
  if (error.code !== '23505') return false;
  return (
    typeof error.constraint_name === 'string' && RETRYABLE_CONSTRAINTS.has(error.constraint_name)
  );
}
