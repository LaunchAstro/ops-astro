// SPDX-License-Identifier: AGPL-3.0-only
//
// `grant.revoke` and `delegation.revoke`: the revocation controls, as commands.
//
// Contract ledger: "current existing grant-manager authority, within its own
// delegation ceiling ... timestamped revocation and audit; next operation
// re-evaluates". Three things follow, and this file is the second and third:
//
// 1. **The grant manager.** The declaration asks `manage` on tasks, so the
//    envelope refuses a caller who is not a manager before anything here runs.
// 2. **Its own ceiling.** A manager may revoke only a grant it could hold
//    itself: `manage` on the grant's own collection *and* the grant's own
//    (collection, action), both live and both at a scope covering the grant's.
//    For a delegation the same test runs over every (collection, action) the
//    delegation reaches. Where a collection has no grantable manage key,
//    revocation asks business-wide access management instead.
//    The action pairs still require their own grants at their effective reach.
// 3. **Re-evaluation.** Nothing is cached. `effectiveGrants` and
//    `resolveDelegation` read `revoked_at` on every call, so the next operation
//    on the same session is refused and one already admitted finishes in the
//    transaction it was admitted in.
//
// The audit row is the envelope's: an applied command writes one naming the
// revoked row's id as its subject, and a refused one writes one with the code.
//
// A revocation is also one of T5's recorded authority-loss transitions.
// The attempts it leaves without work authority are no longer claimable, so
// the same transaction releases their leases and classifies their holds
// through `classifyAuthorityLoss`, under the complete ordered lock set. Both
// handlers discover before any runtime lock and write only after it, and both
// answer with the ids of the holds they classified and nothing else about them.
//
// EX-01. A person's own lease carries no delegation: its work authority is the
// person's own live `write` on the task, read from their person and actor
// subjects, which is exactly what pickup, renewal and handback check. A grant
// revocation that costs a person that authority ends their lease the same way.

import {
  checkAuthority,
  effectiveGrants,
  revokeGrant,
  subjectsOf,
  revokeDelegation,
  withinDelegationCeiling,
  isUuid,
  lastManager,
  lockAccess,
  otherManagers,
  raiseIncident,
} from '../../../core-records/src/index.ts';
import type { TenantQuery, Action, Scope } from '../../../core-records/src/index.ts';
import { classifyAuthorityLoss, requireUnchanged } from '../../../core-runtime/src/index.ts';
import type { Classification } from '../../../core-runtime/src/index.ts';
import type { CommandContext } from './context.ts';
import { declarationOf, isGrantableKey } from '../../../core-wire/src/index.ts';
import { refuseCommand, refuseNotFound } from './refusal.ts';
import { applied, refused, type HandlerOutcome, type Refused } from './outcome.ts';

const NOT_FOUND = refused(refuseNotFound());

const absent = (field: string): HandlerOutcome =>
  refused(refuseCommand('COMMAND_BODY_INVALID', [field], [`Name the ${field} to revoke.`]));

const OUTSIDE_CEILING = refused(
  refuseCommand(
    'SCOPE_NOT_GRANTED',
    [],
    [
      'A manager revokes only what it could hold itself: manage on that collection and the same action, at a covering scope.',
      'Ask a manager whose own grants cover it.',
    ],
  ),
);

/** Whether the caller holds `action` on `collection` at a scope covering `scope`. */
async function holds(
  tx: TenantQuery,
  context: CommandContext,
  collection: string,
  action: Action,
  scope: Scope,
): Promise<boolean> {
  const held = await effectiveGrants(tx, subjectsOf(context.session), {
    collection,
    action,
    scope,
  });
  return held.length > 0;
}

/**
 * The business's access lock, then the caller's business-wide `access:manage`
 * asked again under it. The command's grant check ran before the wait, so a
 * revocation that committed meanwhile would leave the caller acting on a right
 * it no longer holds. The refusal, or undefined while the caller still manages.
 */
export async function lockAccessAsManager(
  tx: TenantQuery,
  context: CommandContext,
): Promise<HandlerOutcome | undefined> {
  await lockAccess(tx);
  return await stillManagesAccess(tx, context);
}

/** The caller's business-wide `access:manage`, asked now: its refusal, or undefined. */
async function stillManagesAccess(
  tx: TenantQuery,
  context: CommandContext,
): Promise<Refused | undefined> {
  const still = await checkAuthority(tx, subjectsOf(context.session), {
    collection: 'access',
    action: 'manage',
    scope: { kind: 'business', id: null },
  });
  return still.ok ? undefined : refused(still.refusal);
}

/** Manager of the collection and holder of the pair: the revoker's ceiling. */
async function withinCeiling(
  tx: TenantQuery,
  context: CommandContext,
  collection: string,
  action: Action,
  scope: Scope,
): Promise<boolean> {
  const hasManagerKey = isGrantableKey(collection, 'manage');
  const managementScope: Scope = hasManagerKey ? scope : { kind: 'business', id: null };
  return (
    (await holds(tx, context, hasManagerKey ? collection : 'access', 'manage', managementScope)) &&
    (await holds(tx, context, collection, action, scope))
  );
}

/**
 * The collection a person's own claim checks `write` in: `task.pickup`'s, so
 * this and pickup cannot come to disagree about which grant a claim rests on.
 */
function claimCollection(): string {
  return declarationOf('task.pickup').collection;
}

/** A live attempt drawing on a person the revoked grant may have covered. */
interface Dependent {
  readonly lease_id: string;
  /** Null for a person's own lease (EX-01), which draws on that person directly. */
  readonly delegation_id: string | null;
  readonly person_id: string;
  /** The holding actor of a person's own lease, whose grants pickup also read. */
  readonly actor_id: string | null;
  readonly task_id: string;
  readonly collections: readonly string[];
}

/**
 * Read-only: the live leases whose authority the grant, or a grant derived
 * from it, may have carried. A revocation collapses what the revoked grant
 * issued (`grants.ts`), so its descendants' subjects are candidates too.
 *
 * `write` only, because that is the work authority a claim draws on: the
 * action `task.pickup`, `task.heartbeat` and `task.handback` are declared
 * under (`surface.ts`), and the one person pickup, renewal and handback each
 * re-read under their locks (T3 line 66: the person uses "the same work/lease
 * contract"). An agent's lease draws on its delegating person, because a
 * delegation's ceiling is that person's own grants (`checkDelegatedAuthority`).
 * A person's own lease draws on the holder's person and actor subjects, the
 * two `subjectsOf` gives their session. A candidate is not yet a loss: the
 * holder may have write through another grant, which is re-read under the locks.
 */
async function dependents(tx: TenantQuery, grantId: string): Promise<readonly Dependent[]> {
  return await tx.query<Dependent>(
    `with recursive revoked as (
       select g.id, g.subject_kind, g.subject_id, g.collection, g.action
         from public.grants g where g.business_id = $1 and g.id = $2
       union
       select c.id, c.subject_kind, c.subject_id, c.collection, c.action
         from public.grants c join revoked p on c.parent_grant_id = p.id
        where c.business_id = $1
     )
     select l.id as lease_id, l.delegation_id, l.authorised_by_person_id as person_id,
            null::uuid as actor_id, l.task_id, d.collections
       from public.leases l
       join public.delegations d on d.business_id = l.business_id and d.id = l.delegation_id
      where l.business_id = $1 and l.state = 'live'
        and d.revoked_at is null and d.settled_at is null
        and exists (select 1 from revoked r
                     where r.subject_kind = 'person' and r.subject_id = l.authorised_by_person_id
                       and r.action = 'write' and r.collection = any(d.collections))
     union all
     select l.id as lease_id, null::uuid, a.person_id, l.holder_actor_id, l.task_id,
            array[$3::text]
       from public.leases l
       join public.actors a
         on a.business_id = l.business_id and a.id = l.holder_actor_id and a.kind = 'person'
      where l.business_id = $1 and l.state = 'live' and l.delegation_id is null
        and exists (select 1 from revoked r
                     where r.action = 'write' and r.collection = $3
                       and ((r.subject_kind = 'person' and r.subject_id = a.person_id)
                            or (r.subject_kind = 'actor' and r.subject_id = l.holder_actor_id)))
      order by lease_id`,
    [tx.businessId, grantId, claimCollection()],
  );
}

/** Whether the attempt's holder of authority still holds write on its task, in every collection. */
async function stillAuthorised(tx: TenantQuery, dependent: Dependent): Promise<boolean> {
  const subjects = [
    { kind: 'person' as const, id: dependent.person_id },
    ...(dependent.actor_id === null ? [] : [{ kind: 'actor' as const, id: dependent.actor_id }]),
  ];
  for (const collection of dependent.collections) {
    // eslint-disable-next-line no-await-in-loop -- the task's collection, and run where minted
    const held = await checkAuthority(tx, subjects, {
      collection,
      action: 'write',
      scope: { kind: 'record', id: dependent.task_id },
    });
    if (!held.ok) return false;
  }
  return true;
}

/**
 * The holds a loss classified, by id only: the response says which work it
 * ended and nothing about whose. One the classifier left held is not listed.
 */
const classifiedHolds = (classified: readonly Classification[]): readonly string[] =>
  classified.filter((each) => each.state !== 'held').map((each) => each.reservationId);

export async function revokeGrantAsManager(
  tx: TenantQuery,
  context: CommandContext,
  grantId: unknown,
): Promise<HandlerOutcome> {
  return await revokeGrantRow(tx, context, grantId, 'ceiling');
}

/**
 * `access.revoke` (C32): any live grant of the business, under
 * `access:manage`, which the envelope has asked over the whole business, so
 * no ceiling is asked here. A grant already revoked is not live, so it is the
 * same `NOT_FOUND` as a made-up one. The authority loss it causes is
 * classified exactly as the manager's revocation classifies it.
 */
export async function revokeGrantOnAccess(
  tx: TenantQuery,
  context: CommandContext,
  grantId: unknown,
): Promise<HandlerOutcome> {
  return await revokeGrantRow(tx, context, grantId, 'access');
}

/**
 * The one revocation of a grant row. Both paths take the business's access
 * lock first (`lockAccess`, the widest, before the grant row), so the last
 * business-wide `access:manage` of a person who can sign in is never revoked
 * by either: two revocations that would each leave one holder serialise on it.
 */
async function revokeGrantRow(
  tx: TenantQuery,
  context: CommandContext,
  grantId: unknown,
  authority: 'ceiling' | 'access',
): Promise<HandlerOutcome> {
  if (typeof grantId !== 'string') return absent('grantId');
  if (!isUuid(grantId)) return NOT_FOUND;
  // The ceiling is asked under the lock below; the access path asks its
  // manager again here.
  if (authority === 'access') {
    const lost = await lockAccessAsManager(tx, context);
    if (lost !== undefined) return lost;
  } else {
    await lockAccess(tx);
  }
  const rows = await tx.query<{
    readonly collection: string;
    readonly action: Action;
    readonly scope_kind: Scope['kind'];
    readonly scope_id: string | null;
    readonly revoked: boolean;
  }>(
    // Locked before the runtime set, outside the global order on purpose:
    // `grants` is not a class in it. The one runtime operation that locks a
    // grant row is `task.pickup`, which holds `for share` on its covering
    // grants (`holdCoveringGrants`) before its own runtime locks, the same
    // order as here. So no transaction waits on a grant row while holding
    // runtime locks, and no cycle can close through it. Two revocations of
    // one grant serialise here, and a pickup and a revocation serialise on the
    // grant row, before either has discovered or locked any work.
    `select collection, action, scope_kind, scope_id, (revoked_at is not null) as revoked
       from public.grants where business_id = $1 and id = $2 for update`,
    [tx.businessId, grantId],
  );
  const grant = rows[0];
  if (grant === undefined) return NOT_FOUND;
  const scope: Scope = { kind: grant.scope_kind, id: grant.scope_id };
  if (
    authority === 'ceiling' &&
    !(await withinCeiling(tx, context, grant.collection, grant.action, scope))
  ) {
    return OUTSIDE_CEILING;
  }
  const already = refused(
    refuseCommand(
      'TRANSITION_NOT_PERMITTED',
      ['revoked'],
      ['This grant is already revoked. A revocation is written once and never undone.'],
    ),
  );
  if (grant.revoked) return authority === 'access' ? NOT_FOUND : already;
  if (
    grant.collection === 'access' &&
    grant.action === 'manage' &&
    grant.scope_kind === 'business' &&
    (await otherManagers(tx, [grantId])) === 0
  ) {
    return refused(lastManager());
  }

  const candidates = await dependents(tx, grantId);
  // The ceiling, or the access manager, was asked before the runtime's locks on the work the
  // grant carries, and a grant of the caller's can expire while it waits on them. It is asked
  // again under those locks, before the revocation: asked after it, it would read the act's
  // own change, and a manager could not revoke a grant their own ceiling rests on.
  const stillEntitled = async (): Promise<Refused | undefined> =>
    authority === 'access'
      ? await stillManagesAccess(tx, context)
      : (await withinCeiling(tx, context, grant.collection, grant.action, scope))
        ? undefined
        : OUTSIDE_CEILING;
  let lapsed: Refused | undefined;
  const loss = await classifyAuthorityLoss(tx, {
    delegationIds: candidates.flatMap((each) =>
      each.delegation_id === null ? [] : [each.delegation_id],
    ),
    personLeases: {
      leaseIds: candidates.flatMap((each) => (each.delegation_id === null ? [each.lease_id] : [])),
      causeId: grantId,
    },
    actorId: context.session.actorId,
    revoke: async () => {
      // The candidate set is part of the lock set, so it is rechecked like
      // the rest of it: a pickup that committed in between is a lease these
      // locks do not cover.
      const current = await dependents(tx, grantId);
      requireUnchanged(
        candidates,
        current,
        'grant.revoke: the dependent attempts changed under discovery; roll back and rediscover rather than extending the lock set',
      );
      lapsed = await stillEntitled();
      if (lapsed !== undefined) return { applied: false, value: null };
      const revokedAt = await revokeGrant(tx, grantId);
      if (revokedAt === null) return { applied: false, value: null };
      // Re-evaluated after the revocation and under the locks: only an
      // attempt whose person now holds no write on its task has lost its
      // work authority. One still covered by another live grant is untouched.
      const lost: string[] = [];
      const lostLeases: string[] = [];
      for (const dependent of current) {
        // eslint-disable-next-line no-await-in-loop -- one per live attempt, each decisive
        if (await stillAuthorised(tx, dependent)) continue;
        if (dependent.delegation_id === null) lostLeases.push(dependent.lease_id);
        else lost.push(dependent.delegation_id);
      }
      return { applied: true, value: revokedAt, lost, lostLeases };
    },
  });
  if (lapsed !== undefined) return lapsed;
  if (!loss.applied || loss.value === null) return already;
  await raiseIncident(tx, loss.classified);
  return applied(grantId, null, {
    grantId,
    revokedAt: loss.value.toISOString(),
    classifiedHolds: classifiedHolds(loss.classified),
  });
}

export async function revokeDelegationAsManager(
  tx: TenantQuery,
  context: CommandContext,
  delegationId: unknown,
): Promise<HandlerOutcome> {
  if (typeof delegationId !== 'string') return absent('delegationId');
  if (!isUuid(delegationId)) return NOT_FOUND;
  const rows = await tx.query<{
    readonly collections: readonly string[];
    readonly actions: readonly Action[];
    readonly purpose_scope_kind: Scope['kind'];
    readonly purpose_scope_id: string | null;
  }>(
    // Discovery, not a lock. The delegation is a class in the global
    // order after cap, envelope, task, run, lineage and lease, so locking it
    // here and then taking those would be the backwards acquisition the
    // contract forbids. These columns are written once at mint; whether the
    // row is still live is read again under the complete set below.
    `select collections, actions, purpose_scope_kind, purpose_scope_id
       from public.delegations where business_id = $1 and id = $2`,
    [tx.businessId, delegationId],
  );
  const delegation = rows[0];
  if (delegation === undefined) return NOT_FOUND;
  const scope: Scope = { kind: delegation.purpose_scope_kind, id: delegation.purpose_scope_id };
  const withinAll = async (): Promise<boolean> => {
    // Run reach exists only inside a task delegation on its purpose task, and
    // no one holds `run:manage`, so its pair is judged on the claim's collection
    // at that scope (ORCH34): each run pair so judged is a task pair it also asks.
    for (const collection of delegation.collections) {
      const actions = delegation.actions.filter((action) =>
        withinDelegationCeiling(collection, action),
      );
      if (actions.length === 0) return false;
      const judged = collection === 'run' ? claimCollection() : collection;
      const reach: Scope = collection === 'docs' ? { kind: 'business', id: null } : scope;
      for (const action of actions) {
        // eslint-disable-next-line no-await-in-loop -- a handful of pairs, each one decisive
        if (!(await withinCeiling(tx, context, judged, action, reach))) return false;
      }
    }
    return true;
  };
  if (!(await withinAll())) return OUTSIDE_CEILING;

  const loss = await classifyAuthorityLoss(tx, {
    delegationIds: [delegationId],
    actorId: context.session.actorId,
    revoke: async () => {
      // Locked first and judged after, on the statement's clock: a delegation
      // that expired while this waited on its row is not live.
      await tx.query(
        `select 1 from public.delegations where business_id = $1 and id = $2 for update`,
        [tx.businessId, delegationId],
      );
      const live = await tx.query<{ readonly live: boolean }>(
        `select (revoked_at is null and settled_at is null and expires_at > clock_timestamp())
                as live
           from public.delegations where business_id = $1 and id = $2`,
        [tx.businessId, delegationId],
      );
      // Clearing the tasks it held is audited in the revoke, as this actor's.
      const revokedAt =
        live[0]?.live === true
          ? await revokeDelegation(tx, delegationId, 'delegation_revoked')
          : null;
      return revokedAt === null
        ? { applied: false, value: null }
        : { applied: true, value: revokedAt, lost: [delegationId], lostLeases: [] };
    },
  });
  const revokedAt = loss.value;
  if (!loss.applied || revokedAt === null) {
    return refused(
      refuseCommand(
        'DELEGATION_NOT_LIVE',
        [],
        [
          'This delegation is already revoked, settled or expired; there is nothing left to revoke.',
        ],
      ),
    );
  }
  await raiseIncident(tx, loss.classified);
  return {
    ...applied(delegationId, null, {
      delegationId,
      revokedAt: revokedAt.toISOString(),
      classifiedHolds: classifiedHolds(loss.classified),
    }),
    // The ceiling was asked before the runtime's task lock and the waits after it; a grant of
    // it that ended during them refuses the revoke at its last judgement, and nothing is kept.
    lastCheck: async () => ((await withinAll()) ? undefined : OUTSIDE_CEILING.refusal),
  };
}

/**
 * The person's live grants, locked in id order, and the live delegations they
 * gave. Discovery for `endPersonAuthority`; the grant rows stay locked.
 */
async function heldAndGiven(
  tx: TenantQuery,
  personId: string,
): Promise<{ readonly grantIds: readonly string[]; readonly given: readonly string[] }> {
  const ids = async (sql: string): Promise<readonly string[]> =>
    (await tx.query<{ readonly id: string }>(sql, [tx.businessId, personId])).map((row) => row.id);
  return {
    grantIds: await ids(
      `select g.id from public.grants g
        where g.business_id = $1 and g.revoked_at is null
          and ((g.subject_kind = 'person' and g.subject_id = $2::uuid)
               or (g.subject_kind = 'actor' and g.subject_id in (
                     select a.id from public.actors a
                      where a.business_id = $1 and a.person_id = $2::uuid)))
        order by g.id
        for update`,
    ),
    given: await ids(
      `select id from public.delegations
        where business_id = $1 and delegate_person_id = $2::uuid
          and revoked_at is null and settled_at is null
        order by id`,
    ),
  };
}

/**
 * Under the complete lock set: revoke the person's grants, then name what lost
 * its authority. Every delegation the person gave that is still live loses its
 * ceiling with their grants; one that expired, even while this waited for its
 * row, has nothing left to revoke. An attempt still covered by another live
 * grant is untouched. An expired delegation still carrying an attempt that
 * lost its authority is named all the same, because its hold is classified on
 * a recorded revocation; `counted` is only the delegations that were live.
 */
async function revokeHeldAndGiven(
  tx: TenantQuery,
  grantIds: readonly string[],
  given: readonly string[],
  candidates: readonly Dependent[],
): Promise<{
  readonly applied: true;
  readonly value: number;
  readonly lost: readonly string[];
  readonly lostLeases: readonly string[];
  readonly counted: number;
}> {
  for (const grantId of grantIds) {
    // eslint-disable-next-line no-await-in-loop -- the person's grants, already locked
    await revokeGrant(tx, grantId);
  }
  const named = [
    ...given,
    ...candidates.flatMap((each) => (each.delegation_id === null ? [] : [each.delegation_id])),
  ];
  const live = new Set(
    (
      await tx.query<{ readonly id: string }>(
        `select id from public.delegations
          where business_id = $1 and id = any($2::uuid[])
            and revoked_at is null and settled_at is null and expires_at > clock_timestamp()`,
        [tx.businessId, named],
      )
    ).map((row) => row.id),
  );
  const lost = new Set(given.filter((id) => live.has(id)));
  const lostLeases: string[] = [];
  for (const dependent of candidates) {
    // eslint-disable-next-line no-await-in-loop -- one per live attempt, each decisive
    if (await stillAuthorised(tx, dependent)) continue;
    if (dependent.delegation_id === null) lostLeases.push(dependent.lease_id);
    else lost.add(dependent.delegation_id);
  }
  const counted = [...lost].filter((id) => live.has(id)).length;
  return { applied: true, value: grantIds.length, lost: [...lost], lostLeases, counted };
}

/** What ending a person's authority revoked, by count, and the holds it classified. */
export interface EndedAuthority {
  readonly grantsRevoked: number;
  readonly delegationsRevoked: number;
  readonly classifiedHolds: readonly string[];
}

/**
 * `access.end` (C58): every live grant the person holds, as themselves or as
 * their acting identity, and every delegation they gave an agent, ended in one
 * authority-loss classification, so the work they carried is classified
 * exactly as a revocation classifies it, and each task manager is told of a
 * hold it quarantined as a revocation tells them.
 *
 * The caller holds the access lock. The person's grant rows are locked next,
 * all of them and in id order, before any runtime lock: the order a single
 * revocation takes (the access lock, the grant row, the runtime set), and the
 * order `task.pickup` holds its covering grants in. Locking them one at a time
 * between classifications would wait on a grant row while holding runtime
 * locks, the cycle `revokeGrantRow` is written to avoid. One classification
 * takes one complete lock set. `endedBy` is the actor of the person ending
 * the access, whom each agent's clear from its task names.
 */
export async function endPersonAuthority(
  tx: TenantQuery,
  personId: string,
  endedBy: string,
): Promise<EndedAuthority> {
  const { grantIds, given } = await heldAndGiven(tx, personId);
  const discover = async (): Promise<readonly Dependent[]> => {
    const found: Dependent[] = [];
    for (const grantId of grantIds) {
      // eslint-disable-next-line no-await-in-loop -- one per grant the person holds
      found.push(...(await dependents(tx, grantId)));
    }
    return found;
  };
  const candidates = await discover();
  let delegationsRevoked = 0;
  const loss = await classifyAuthorityLoss(tx, {
    delegationIds: [
      ...given,
      ...candidates.flatMap((each) => (each.delegation_id === null ? [] : [each.delegation_id])),
    ],
    personLeases: {
      leaseIds: candidates.flatMap((each) => (each.delegation_id === null ? [each.lease_id] : [])),
      // The recorded cause of a person's own lease: a grant this act revoked.
      causeId: grantIds[0] ?? personId,
    },
    actorId: endedBy,
    revoke: async () => {
      requireUnchanged(
        candidates,
        await discover(),
        'access.end: the dependent attempts changed under discovery; roll back and rediscover rather than extending the lock set',
      );
      const written = await revokeHeldAndGiven(tx, grantIds, given, candidates);
      delegationsRevoked = written.counted;
      return written;
    },
  });
  await raiseIncident(tx, loss.classified);
  return {
    grantsRevoked: loss.value,
    delegationsRevoked,
    classifiedHolds: classifiedHolds(loss.classified),
  };
}
