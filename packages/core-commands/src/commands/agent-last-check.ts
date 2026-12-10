// SPDX-License-Identifier: AGPL-3.0-only

import {
  checkDelegatedAuthority,
  delegationStandsAt,
  resolveLiveById,
  resolveSettledByLease,
  type Delegation,
  type TenantQuery,
} from '../../../core-records/src/index.ts';
import type { AgentCall } from './agent-call.ts';
import {
  leaseHeldAt,
  leaseReason,
  lockedInstant,
  type LeaseClaimant,
} from '../../../core-runtime/src/index.ts';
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
      return await servingLease(tx, call, held);
    });
}

const LEASE_FIX = 'Send this call under the lease and fence your own pickup issued.';

/** A settled handback still answers to its original expiry; an observation needs only ownership. */
async function servingLease(
  tx: TenantQuery,
  call: AgentCall,
  delegation: Delegation,
): Promise<CommandRefusal | undefined> {
  if (call.declaration.runtimeShaped !== 'leaseId') return undefined;
  const { leaseId, fence } = call.request;
  if (typeof leaseId !== 'string' || typeof fence !== 'number') {
    return refuseCommand('LEASE_NOT_OWNED', [], [leaseReason('not_owned'), LEASE_FIX]);
  }
  const delegationId = delegation.id;
  const at = await lockedInstant(tx);
  const caller = await servingClaimant(tx, call, delegation, leaseId, at);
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

/** Mirror broker-holds.ts:holdsWork only for helper spend, retaining holder-only lease commands. */
async function servingClaimant(
  tx: TenantQuery,
  call: AgentCall,
  delegation: Delegation,
  leaseId: string,
  at: string,
): Promise<LeaseClaimant> {
  const caller = {
    claimant: 'agent' as const,
    actorId: call.session.actorId,
    delegationId: delegation.id,
  };
  if (call.request.command !== 'model.call' || delegation.parentDelegationId === null)
    return caller;
  const [parent] = await tx.query<{ readonly agent_actor_id: string; readonly id: string }>(
    `select d.agent_actor_id, d.id from public.delegations d
       join public.leases l on l.business_id = d.business_id and l.delegation_id = d.id
         and l.holder_actor_id = d.agent_actor_id
      where d.business_id = $1 and d.id = $2 and l.id = $3
        and ${delegationStandsAt('$4::timestamptz')}`,
    [tx.businessId, delegation.parentDelegationId, leaseId, at],
  );
  return parent === undefined
    ? caller
    : { claimant: 'agent', actorId: parent.agent_actor_id, delegationId: parent.id };
}
