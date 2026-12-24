// SPDX-License-Identifier: AGPL-3.0-only
//
// Whose authority a pickup claims under (`pickup.ts`): the claimant's grant subjects, whether the
// claimant may work the task at an instant, and, at a stop at a spent hold, the agent's live
// delegation for the purpose, which refuses the stop as `mintDelegation` refuses a second mint.

import { lockPurposeDelegation, refuseCommand } from '../../core-records/src/index.ts';
import type { Subject, TenantQuery } from '../../core-records/src/index.ts';
import { lockedInstant } from './clock.ts';
import { personWriteLive } from './lease-ownership.ts';
import type { AgentPickupRequest, PickupRequest } from './pickup.ts';
import { checkAuthorityAt } from './recovery.ts';
import { refuse, type RuntimeResult } from './refusals.ts';

/** What the claim found behind the reservation that its authority is judged on. */
interface Claimed {
  readonly task_id: string;
  readonly version_id: string;
  readonly purpose: string;
}

/** Who the claim's authority is read from, as grant subjects. */
export function authoritySubjects(request: PickupRequest): readonly Subject[] {
  return request.claimant === 'person'
    ? [
        { kind: 'person', id: request.personId },
        { kind: 'actor', id: request.actorId },
      ]
    : [
        { kind: 'person', id: request.authorisedByPersonId },
        { kind: 'actor', id: request.mintedByActorId },
      ];
}

/**
 * The claimant's authority at the locked instant, read and never written: a
 * person's live write on the task, or the delegating person's live grants for
 * every action the agent's delegation would carry, and no launch of the agent's
 * own on the task that is open, or was revoked, beside the one it claims under.
 * Asked before a stop at a spent hold commits its ask (`claimHold`), so a
 * caller without it moves nothing.
 */
export async function claimantMayWork(
  tx: TenantQuery,
  request: PickupRequest,
  found: Claimed,
  lockedAt: string,
): Promise<RuntimeResult<undefined>> {
  if (request.claimant === 'person') {
    const person = { subjects: authoritySubjects(request), collection: request.collection };
    if (!(await personWriteLive(tx, person, found.task_id, lockedAt))) {
      return refuse(
        'SCOPE_NOT_GRANTED',
        'no live grant of yours covers work on this task',
        'Ask a manager for write on this task, or leave it for a holder who has it.',
      );
    }
    return { ok: true, value: undefined };
  }
  const actions = ['read', 'comment', 'write'] as const;
  for (const action of actions) {
    // Sequential, as the authority module's own check is: one transaction,
    // one connection.
    // oxlint-disable-next-line no-await-in-loop
    const delegable = await checkAuthorityAt(
      tx,
      [{ kind: 'person', id: request.authorisedByPersonId }],
      { collection: request.collection, action, scope: { kind: 'business', id: null } },
      lockedAt,
    );
    if (!delegable.ok) {
      return {
        ok: false,
        refusal: refuseCommand(
          'DELEGATION_WIDENS',
          [],
          [
            `the delegating person holds no live ${action} grant on ${request.collection}`,
            'narrow the purpose, or grant the person that authority first',
          ],
        ),
      };
    }
  }
  return (await outsideLaunch(tx, request, found)) ?? { ok: true, value: undefined };
}

/**
 * An agent with an open launch on this task claims its work only under that
 * launch, so the launch's revoke ends what the pickup mints (#2193). Open until
 * it is ended, its delegation live or not. A launch whose delegation was
 * revoked stands in the way after it has ended too, whatever cause its ending
 * kept, until a person launches this agent on the task again or approves the
 * version claimed after the revoke. Read under the task's lock, which a launch
 * opens under and a take ends one under, so neither moves unseen.
 */
async function outsideLaunch(
  tx: TenantQuery,
  request: AgentPickupRequest,
  found: Claimed,
): Promise<RuntimeResult<never> | null> {
  const [others] = await tx.query<{ readonly open: boolean; readonly stopped: boolean }>(
    `select coalesce(bool_or(l.state <> 'ended'), false) as open,
            coalesce(bool_or(d.revoked_at is not null
              and not exists (select 1 from public.task_launches n
                               where n.business_id = l.business_id and n.task_id = l.task_id
                                 and n.agent_actor_id = l.agent_actor_id
                                 and n.launched_at > d.revoked_at)
              and not exists (select 1 from public.gate_decisions g
                               where g.business_id = l.business_id and g.version_id = $5
                                 and g.decision = 'approve' and g.decided_at > d.revoked_at)),
              false) as stopped
       from public.task_launches l
       join public.delegations d on d.business_id = l.business_id and d.id = l.delegation_id
      where l.business_id = $1 and l.task_id = $2 and l.agent_actor_id = $3
        and l.delegation_id is distinct from $4::uuid`,
    [
      tx.businessId,
      found.task_id,
      request.agentActorId,
      request.launchDelegationId ?? null,
      found.version_id,
    ],
  );
  if (others?.open === true) {
    return launchRefusal('DELEGATION_ALREADY_LIVE', [
      'this agent has an open launch on this task, and its work is claimed under that launch alone',
      "Take the launch with task.take_launch, then pick up under the launch's credential.",
    ]);
  }
  if (others?.stopped !== true) return null;
  return launchRefusal('DELEGATION_REVOKED', [
    "this agent's launch on this task was revoked, and nobody has launched or approved it since",
    'Ask a person to launch the task again, or to approve a new version of the work.',
  ]);
}

const launchRefusal = (
  code: 'DELEGATION_ALREADY_LIVE' | 'DELEGATION_REVOKED',
  fixes: readonly string[],
): RuntimeResult<never> => ({ ok: false, refusal: refuseCommand(code, [], fixes) });

/**
 * The agent's live delegation for this purpose, refused as `mintDelegation`
 * refuses a second one: its row locked, its expiry judged after that wait at
 * the clock. A stop at a spent hold mints nothing, so it asks here, and the
 * refusal takes the stop's ask back with the rest of the transaction.
 */
async function liveDelegationRefusal(
  tx: TenantQuery,
  request: PickupRequest,
  found: Claimed,
): Promise<RuntimeResult<never> | null> {
  if (request.claimant === 'person') return null;
  const held = await lockPurposeDelegation(tx, request.agentActorId, found.purpose);
  if (held === undefined || held.expired) return null;
  return {
    ok: false,
    refusal: refuseCommand(
      'DELEGATION_ALREADY_LIVE',
      [],
      [
        `this agent already holds a live delegation for the purpose ${found.purpose}`,
        'Use the credential already issued for it, or hand the work back so the delegation settles.',
      ],
    ),
  };
}

/**
 * A stop at a spent hold keeps its ask (`stopped`), so only a claimant with the authority makes
 * it, and an agent already working the purpose under a live delegation is refused as its mint is.
 * The delegation's row is waited on first and the authority judged at the clock read after that
 * wait, never at an instant read before it: a grant that lapsed while the stop waited asks nothing.
 */
export async function keptStop(
  tx: TenantQuery,
  request: PickupRequest,
  found: Claimed,
  stopped: RuntimeResult<never>,
): Promise<RuntimeResult<never>> {
  const live = await liveDelegationRefusal(tx, request, found);
  const may = await claimantMayWork(tx, request, found, await lockedInstant(tx));
  if (!may.ok) return may;
  return live ?? stopped;
}
