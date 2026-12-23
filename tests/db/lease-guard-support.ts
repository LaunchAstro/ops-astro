// SPDX-License-Identifier: AGPL-3.0-only
//
// What the lease guard's two suites share (`20261004040200_lease_pickup_path`): a
// statement written straight as the application role in a transaction that
// always rolls back, approved work nobody has picked up, an agent's delegation
// for it, a claim held behind another transaction, and a person's own pickup through the production command entry. Not a
// suite.

import { randomUUID } from 'node:crypto';
import { mintDelegation } from '../../packages/core-records/src/authority/delegations.ts';
import type { TenantQuery } from '../../packages/core-records/src/tenancy/database.ts';
import { hold, waitingOn } from '../support/lock-waits.ts';
import {
  appliedDetail,
  approve,
  asPerson,
  createTask,
  freshPurpose,
  propose,
  racer,
  settle,
  type Detail,
  type Schedules,
} from '../runtime/schedules-harness.ts';

/** Thrown to end a transaction whose write was accepted, so the world keeps no trace of it. */
const ACCEPTED = new Error('accepted, rolled back');

export type Answer =
  | { readonly accepted: true; readonly rows: readonly Record<string, unknown>[] }
  | { readonly accepted: false; readonly code: string; readonly message: string };

/** One statement as the application role in `business`, always rolled back. */
export async function asApp(
  s: Schedules,
  business: string,
  text: string,
  parameters: readonly unknown[],
): Promise<Answer> {
  let rows: readonly Record<string, unknown>[] = [];
  try {
    await s.db.admin.transaction(async (execute) => {
      await execute('set local role ops_astro_app');
      await execute(`select set_config('app.business_id', $1, true)`, [business]);
      // Plain rows, so a caller compares values and not the driver's result class.
      rows = (await execute<Record<string, unknown>>(text, parameters)).map((row) =>
        Object.assign({}, row),
      );
      throw ACCEPTED;
    });
  } catch (error) {
    if (error === ACCEPTED) return { accepted: true, rows };
    const failed = error as { code?: unknown };
    return { accepted: false, code: String(failed.code), message: String(error) };
  }
  throw new Error('the transaction neither threw nor rolled back');
}

/** Proposed and approved on a new task, and picked up by nobody: a held, unleased reservation. */
export async function approvedWork(s: Schedules): Promise<Detail> {
  const taskId = await createTask(s, `lease guard ${randomUUID()}`);
  const proposal = await propose(s, taskId, { maximumMinor: 2_000, purpose: freshPurpose() });
  return { ...(await approve(s, proposal)), taskId };
}

/** A delegation for the agent on `taskId`, from the approving person, ending at `expires`. */
export async function agentDelegation(
  s: Schedules,
  taskId: unknown,
  expires: Date,
): Promise<string> {
  return await s.db.app.withBusiness(s.business, async (tx) => {
    const minted = await mintDelegation(tx, {
      agentActorId: s.agentActorId,
      delegatePersonId: s.decider.personId,
      mintedByActorId: s.decider.actorId,
      purpose: `lease_guard_${randomUUID().slice(0, 8)}`,
      collections: ['task'],
      actions: ['read', 'comment', 'write'],
      purposeScope: { kind: 'record', id: String(taskId) },
      expiresAt: expires,
    });
    if (!minted.ok) throw new Error(`mint refused ${minted.refusal.code}`);
    return minted.value.delegation.id;
  });
}

/** One claim through the pickup path, in the caller's transaction; answers its fence. */
export async function takeLease(tx: TenantQuery, parameters: readonly unknown[]): Promise<number> {
  const [row] = await tx.query<{ readonly fence: number }>(
    `select public.take_lease($1, $2, $3, $4, $5, $6, $7)::int as fence`,
    parameters,
  );
  return Number(row?.fence);
}

/**
 * What `first` locks is held open on its own connection; the claim `second`
 * names is seen parked behind it; `meanwhile` commits on a third connection;
 * the first transaction then ends `ending`.
 */
export async function claimBehind(
  s: Schedules,
  first: (tx: TenantQuery) => Promise<unknown>,
  second: readonly unknown[],
  ending: 'commit' | 'rollback',
  meanwhile: () => Promise<unknown> = async () => await Promise.resolve(),
): Promise<PromiseSettledResult<number>> {
  const competitor = await hold(s.db.appUrl, s.business, first, ending);
  const database = racer(s);
  try {
    // Settled as it starts, so its refusal is never an unhandled rejection.
    const claiming = settle([
      database.withBusiness(s.business, async (tx) => await takeLease(tx, second)),
    ]);
    await waitingOn(s.db.admin, 'transactionid', 'take_lease');
    await meanwhile();
    await competitor.letGo();
    const [settled] = await claiming;
    return settled as PromiseSettledResult<number>;
  } finally {
    await competitor.letGo().catch(() => null);
    await database.close();
  }
}

/** The decider picks the reservation up as themselves, on the person route. */
export async function personPickup(s: Schedules, reservationId: unknown): Promise<Detail> {
  const body = { command: 'task.pickup', operationId: randomUUID(), reservationId };
  return appliedDetail(await asPerson(s, { ...body, leaseSeconds: 600 }), 'person pickup');
}

/** The lease row as the owner reads it. */
export async function leaseRow(s: Schedules, leaseId: unknown): Promise<Record<string, unknown>> {
  const found = await s.db.admin.execute<Record<string, unknown>>(
    `select holder_actor_id, delegation_id, fence::int as fence, state, expires_at
       from public.leases where id = $1`,
    [leaseId],
  );
  return found[0] ?? {};
}
