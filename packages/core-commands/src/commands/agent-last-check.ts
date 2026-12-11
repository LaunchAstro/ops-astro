// SPDX-License-Identifier: AGPL-3.0-only

import {
  checkDelegatedAuthority,
  resolveLiveById,
  resolveSettledByLease,
  type Delegation,
  type TenantQuery,
} from '../../../core-records/src/index.ts';
import type { AgentCall } from './agent-call.ts';
import { holdsWork } from '../../../core-custody/src/index.ts';
import { leaseHeldAt, leaseReason, lockedInstant } from '../../../core-runtime/src/index.ts';
import { isRefused, type HandlerOutcome, type JudgedLast } from './outcome.ts';
import { refuseCommand, type CommandRefusal } from './refusal.ts';

type LastCheck = () => Promise<CommandRefusal | undefined>;

/** Keep a handler's additional judgement, then ask its serving authority after all waits. */
export function judged(outcome: HandlerOutcome, lastCheck: LastCheck): JudgedLast {
  if (isRefused(outcome)) return outcome;
  return {
    ...outcome,
    lastCheck: async () => (await outcome.lastCheck?.()) ?? (await lastCheck()),
  };
}

type DelegatedServe<O extends object> = (
  tx: TenantQuery,
  call: AgentCall,
  operands: O,
  delegation: Delegation,
  recordId: string | undefined,
) => Promise<HandlerOutcome>;

/**
 * The record or purpose served, judged on its delegation and grants at a fresh clock. A
 * handback settled its own delegation; it must still be unrevoked and unexpired. Lease
 * operations retain their existing rules: observations may settle after expiry, while the
 * other live-lease commands must still own a live lease after the identity waits.
 */
export function serveDelegated<O extends object>(
  serve: DelegatedServe<O>,
  scopeKind: 'record' | 'party' | 'purpose' = 'record',
): (
  tx: TenantQuery,
  call: AgentCall,
  operands: O,
  delegation: Delegation,
  recordId?: string,
) => Promise<JudgedLast> {
  return async (tx, call, operands, delegation, recordId) =>
    judged(await serve(tx, call, operands, delegation, recordId), async () => {
      const held =
        call.request.command === 'task.handback'
          ? await resolveSettledByLease(
              tx,
              call.session.actorId,
              String(call.request['leaseId']),
              call.credential ?? '',
            )
          : await resolveLiveById(tx, call.session.actorId, delegation.id);
      if (held === undefined) {
        return refuseCommand(
          'DELEGATION_NOT_LIVE',
          [],
          ['ask the authorising person for a current delegation'],
        );
      }
      const scope =
        scopeKind === 'purpose'
          ? held.purposeScope
          : { kind: 'record' as const, id: recordId ?? held.purposeScope.id };
      const reach = await checkDelegatedAuthority(tx, held, {
        collection:
          scopeKind === 'purpose' ? (held.collections[0] ?? 'task') : call.declaration.collection,
        action: scopeKind === 'purpose' ? 'read' : call.declaration.action,
        scope,
        ...(scopeKind === 'party' ? { grantScope: { kind: 'party' as const, id: scope.id } } : {}),
      });
      if (!reach.ok) return reach.refusal;
      return await servingLease(tx, call, held.id);
    });
}

const LEASE_FIX = 'Send this call under the lease and fence your own pickup issued.';

/** A settled handback still answers to its original expiry; an observation needs only ownership. */
async function servingLease(
  tx: TenantQuery,
  call: AgentCall,
  delegationId: string,
): Promise<CommandRefusal | undefined> {
  if (call.declaration.runtimeShaped !== 'leaseId') return undefined;
  const { leaseId, fence } = call.request;
  if (typeof leaseId !== 'string' || typeof fence !== 'number') {
    return refuseCommand('LEASE_NOT_OWNED', [], [leaseReason('not_owned'), LEASE_FIX]);
  }
  const caller = await leaseCaller(tx, call, delegationId, leaseId);
  if (caller === undefined) {
    return refuseCommand('LEASE_NOT_OWNED', [], [leaseReason('not_owned'), LEASE_FIX]);
  }
  const at = await lockedInstant(tx);
  if (call.request.command === 'task.handback') {
    const [lease] = await tx.query<{ readonly expired: boolean }>(
      `select expires_at <= $6::timestamptz as expired from public.leases l
        where business_id = $1 and id = $2 and holder_actor_id = $3
          and delegation_id = $4 and fence = $5 and state = 'released'
          and fence = (select max(fence) from public.leases
                        where business_id = l.business_id and task_id = l.task_id)`,
      [tx.businessId, leaseId, caller.actorId, delegationId, fence, at],
    );
    if (lease === undefined) {
      return refuseCommand('LEASE_NOT_OWNED', [], [leaseReason('not_owned'), LEASE_FIX]);
    }
    return lease.expired
      ? refuseCommand('LEASE_EXPIRED', [], [leaseReason('expired'), LEASE_FIX])
      : undefined;
  }
  const owned = await leaseHeldAt(
    tx,
    caller,
    { leaseId, fence },
    at,
    LEASE_FIX,
    call.request.command !== 'task.observe',
  );
  return owned === undefined || owned.ok ? undefined : owned.refusal;
}

/** Model spend admits a live helper; every other lease command needs the holder itself. */
async function leaseCaller(
  tx: TenantQuery,
  call: AgentCall,
  delegationId: string,
  leaseId: string,
): Promise<
  | { readonly claimant: 'agent'; readonly actorId: string; readonly delegationId: string }
  | undefined
> {
  const caller = { claimant: 'agent' as const, actorId: call.session.actorId, delegationId };
  if (call.request.command !== 'model.call') return caller;
  const [lease] = await tx.query<{ holder_actor_id: string; delegation_id: string | null }>(
    `select holder_actor_id, delegation_id from public.leases
      where business_id = $1 and id = $2`,
    [tx.businessId, leaseId],
  );
  if (
    lease === undefined ||
    lease.delegation_id === null ||
    !(await holdsWork(
      tx,
      {
        actorId: caller.actorId,
        delegationId,
        attendedByPersonId: null,
      },
      lease,
    ))
  )
    return undefined;
  // Once the broker proves this caller may spend, keep the existing fence and live-lease checks.
  return { claimant: 'agent', actorId: lease.holder_actor_id, delegationId: lease.delegation_id };
}
