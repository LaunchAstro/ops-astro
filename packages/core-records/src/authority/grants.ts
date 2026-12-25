// SPDX-License-Identifier: AGPL-3.0-only
/* eslint-disable max-lines -- the one home of effective scope and its fingerprints */
//
// Effective scope, computed inside the transaction that serves the call.
//
// Nothing here caches. A resolved permission set held across calls is a second
// owner of an authority the grant rows already own, and it is what makes a
// revocation bite "soon" instead of on the next call.
//
// The chain walk is what makes a manager's revocation collapse what that
// manager issued: a derived grant is effective only while its parent is
// effective and still covers it, up to a root grant. So the subset relation is
// re-checked here at use time, not trusted from grant time.

import { clientTaskRead } from './client-task-read.ts';
import { EFFECTIVE } from './effective.ts';
import { refuseCommand, type CommandRefusal } from '../register.ts';
import type { TenantQuery } from '../tenancy/database.ts';
import type { Session } from '../identity/login-resolution.ts';

export type SubjectKind = 'person' | 'group' | 'actor';
export type ScopeKind = 'business' | 'party' | 'record';
export type Action = 'read' | 'comment' | 'write' | 'assign' | 'decide' | 'share' | 'manage';

export interface Subject {
  readonly kind: SubjectKind;
  readonly id: string;
  /**
   * The `collection:action` keys this subject is asked within, when it stands
   * for an agent credential's call (API-2); absent, every key it holds.
   */
  readonly within?: readonly string[];
  /**
   * An acting identity whose grants count only while it is active, judged in
   * the statement that reads them (#1499): a delegation's minting identity
   * (`delegatingSubjects`). A dormant identity grants nothing, as
   * `heldPermissions` shows it.
   */
  readonly whileActive?: true;
}

/** `id` is null exactly at business scope, which is the whole tenant. */
export interface Scope {
  readonly kind: ScopeKind;
  readonly id: string | null;
}

export interface ScopeRequest {
  readonly collection: string;
  readonly action: Action;
  readonly scope: Scope;
}

export type RefusalCode = 'SCOPE_NOT_GRANTED' | 'GRANT_WIDENS' | 'GRANT_DEEPENS';

/**
 * Returned, never thrown, and carrying no value the caller was not already
 * shown: the register's one refusal, its reason first in `fixes`.
 */
export type Decision<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly refusal: CommandRefusal<RefusalCode> };

/**
 * `operations:manage`, from the permission key catalogue: the key every
 * operator act on the installation's machine asks, staging preparation and the
 * promotion step first (ticket S0-1). A person's key: it is asked on a person's
 * own session, over the whole business, and a call carrying an agent's sign-in
 * or a delegation is refused before it is asked (`scripts/ops/operator.ts`).
 */
export const OPERATIONS_MANAGE: { readonly collection: 'operations'; readonly action: 'manage' } = {
  collection: 'operations',
  action: 'manage',
};

export interface EffectiveGrant {
  readonly id: string;
  readonly scope_kind: ScopeKind;
  readonly scope_id: string | null;
  readonly can_delegate: boolean;
  readonly may_permit_delegation: boolean;
  readonly expires_at: Date | null;
}

/** A session presents two identities, and a grant may name either. */
export function subjectsOf(session: Session): readonly Subject[] {
  // An agent credential's call stands on its person's grants alone, and only
  // within the keys they ticked (API-2): never the agent actor's own rows.
  if (session.credentialScope !== undefined) {
    return [{ kind: 'person', id: session.personId, within: session.credentialScope }];
  }
  return [
    { kind: 'person', id: session.personId },
    { kind: 'actor', id: session.actorId },
  ];
}

export { EFFECTIVE };

/** The subjects that may be asked about this key: every one not held within other keys. */
export function askedFor(
  subjects: readonly Subject[],
  request: { readonly collection: string; readonly action: string },
): readonly Subject[] {
  const key = `${request.collection}:${request.action}`;
  return subjects.filter((subject) => subject.within?.includes(key) ?? true);
}

/** Every grant that authorises this request right now. Empty is a refusal, not an answer. */
export async function effectiveGrants(
  tx: TenantQuery,
  every: readonly Subject[],
  request: ScopeRequest,
  reach: 'task-client' | 'exact' = 'task-client',
): Promise<readonly EffectiveGrant[]> {
  const subjects = askedFor(every, request);
  return await tx.query<EffectiveGrant>(
    `${EFFECTIVE}
     select e.id, e.scope_kind, e.scope_id, e.can_delegate, e.may_permit_delegation, e.expires_at
       from effective e
      where e.collection = $1
        and e.action = $2
        and exists (select 1 from unnest($3::text[], $4::uuid[]) as s (kind, id)
                     where s.kind = e.subject_kind and s.id = e.subject_id)
        and (e.subject_kind <> 'actor' or not (e.subject_id = any($7::uuid[]))
             or exists (select 1 from public.actors a
                         where a.business_id = e.business_id and a.id = e.subject_id
                           and a.active))
        and (e.scope_kind = 'business'
             or (e.scope_kind = $5 and e.scope_id = $6::uuid)
             or ($8::boolean and $5 = 'record' and exists (
                   select 1 from public.records cr
                    where cr.business_id = $9 and cr.id = $6::uuid
                      and ${clientTaskRead('e', 'cr')})))`,
    [
      request.collection,
      request.action,
      subjects.map((subject) => subject.kind),
      subjects.map((subject) => subject.id),
      request.scope.kind,
      request.scope.id,
      subjects.filter((subject) => subject.whileActive === true).map((subject) => subject.id),
      reach === 'task-client',
      tx.businessId,
    ],
  );
}

/**
 * Every grant the subjects hold right now, as one opaque value. It changes
 * whenever one of them is issued, revoked or expires, or loses the parent it
 * was delegated under, so a cache keyed by it never outlives the authority it
 * was worked out under (C4 rollup scope).
 */
export async function grantFingerprint(
  tx: TenantQuery,
  subjects: readonly Subject[],
): Promise<string> {
  // One row per ticked key for a subject held within keys (API-2), so only
  // those keys' grants count; a key of null stands for every key.
  const asked = subjects.flatMap((subject) =>
    (subject.within ?? [null]).map((key) => ({ kind: subject.kind, id: subject.id, key })),
  );
  const [row] = await tx.query<{ readonly fingerprint: string }>(
    `${EFFECTIVE}
     select encode(sha256(convert_to(coalesce(string_agg(e.id::text, ',' order by e.id), ''),
                                     'UTF8')), 'hex') as fingerprint
       from effective e
      where exists (select 1 from unnest($1::text[], $2::uuid[], $3::text[]) as s (kind, id, key)
                     where s.kind = e.subject_kind and s.id = e.subject_id
                       and (s.key is null or s.key = e.collection || ':' || e.action))`,
    [asked.map((s) => s.kind), asked.map((s) => s.id), asked.map((s) => s.key)],
  );
  if (row === undefined) throw new Error('grant fingerprint answered no row');
  return row.fingerprint;
}

/**
 * Every grant row naming the subjects, revoked ones too, and the transaction
 * that last wrote each. The app role cannot delete a grant, so an issue adds a
 * row and a revoke rewrites one: a grant issued and revoked between two reads
 * moves this even when it leaves `grantFingerprint` where it was.
 */
export async function grantRowsFingerprint(
  tx: TenantQuery,
  subjects: readonly Subject[],
): Promise<string> {
  const [row] = await tx.query<{ readonly fingerprint: string }>(
    `select encode(sha256(convert_to(coalesce(
              string_agg(g.id::text || ':' || g.xmin::text, ',' order by g.id), ''),
            'UTF8')), 'hex') as fingerprint
       from public.grants g
      where exists (select 1 from unnest($1::text[], $2::uuid[]) as s (kind, id)
                     where s.kind = g.subject_kind and s.id = g.subject_id)`,
    [subjects.map((subject) => subject.kind), subjects.map((subject) => subject.id)],
  );
  if (row === undefined) throw new Error('grant rows fingerprint answered no row');
  return row.fingerprint;
}

/**
 * The check a serving operation makes. A denied read says so with a code and a
 * fix; it never comes back as an empty list, because empty and denied are
 * different answers and only one of them is honest here.
 */
export async function checkAuthority(
  tx: TenantQuery,
  subjects: readonly Subject[],
  request: ScopeRequest,
  reach: 'task-client' | 'exact' = 'task-client',
): Promise<Decision<readonly EffectiveGrant[]>> {
  const grants = await effectiveGrants(tx, subjects, request, reach);
  if (grants.length === 0) {
    return refuse('SCOPE_NOT_GRANTED', 'no live grant covers it', 'ask a holder who may delegate');
  }
  return { ok: true, value: grants };
}

export interface ProposedGrant {
  readonly subject: Subject;
  readonly scope: Scope;
  readonly collection: string;
  readonly action: Action;
  readonly canDelegate?: boolean;
  /** Only a root grant may carry it; a derived one is refused `GRANT_DEEPENS`. */
  readonly mayPermitDelegation?: boolean;
  readonly expiresAt?: Date | null;
  /** The granter's own row. Null issues a root grant, given under the granter's own key. */
  readonly parentGrantId: string | null;
  readonly grantedByActorId: string;
}

/**
 * Issue a grant. A derived one must sit inside a grant its granter actually
 * holds — checked here so the refusal names the rule it broke, and checked
 * again by `EFFECTIVE` on every use, so a row that got in around this function
 * never becomes authority. A root one stands on what `grantedByActorId`'s
 * person holds: `access:manage`, or the share its scope asks
 * (`public.issue_grant` says which).
 */
export async function issueGrant(
  tx: TenantQuery,
  granter: readonly Subject[],
  proposed: ProposedGrant,
): Promise<Decision<string>> {
  const canDelegate = proposed.canDelegate ?? false;
  const mayPermit = proposed.mayPermitDelegation ?? false;
  const ends = proposed.expiresAt ?? null;

  if (proposed.parentGrantId !== null) {
    const exceeded = await exceedsGranter(tx, granter, proposed, canDelegate, mayPermit, ends);
    if (exceeded !== undefined) return exceeded;
  }

  // The one way a grant is written (20261223094500, #3698): the database inserts
  // the row, then judges the giver's authority again after the insert's waits,
  // and keeps nothing it does not cover.
  const [issued] = await tx.query<{ readonly id: string | null }>(
    `select public.issue_grant($1, $2::uuid, $3, $4::uuid, $5, $6, $7, $8, $9::uuid, $10::uuid,
                               $11::timestamptz) as id`,
    [
      proposed.subject.kind,
      proposed.subject.id,
      proposed.scope.kind,
      proposed.scope.id,
      proposed.collection,
      proposed.action,
      canDelegate,
      mayPermit,
      proposed.parentGrantId,
      proposed.grantedByActorId,
      ends,
    ],
  );
  if (issued === undefined) throw new Error('issueGrant: the grant path answered no row');
  if (issued.id === null) {
    return refuse('SCOPE_NOT_GRANTED', 'the giver may not give it', 'ask a holder who may');
  }
  return { ok: true, value: issued.id };
}

/** The four ways a derived grant can exceed the grant it is cut from. */
async function exceedsGranter(
  tx: TenantQuery,
  granter: readonly Subject[],
  proposed: ProposedGrant,
  canDelegate: boolean,
  mayPermit: boolean,
  ends: Date | null,
): Promise<Decision<never> | undefined> {
  if (mayPermit) return refuse('GRANT_DEEPENS', 'only a root grant may permit it', 'drop it');

  const held = await effectiveGrants(tx, granter, proposed, 'exact');
  const parent = held.find((grant) => grant.id === proposed.parentGrantId);
  if (parent === undefined) {
    return refuse('GRANT_WIDENS', 'the granter holds no live grant covering it', 'narrow it');
  }
  if (!parent.can_delegate) {
    return refuse('GRANT_WIDENS', 'that grant may not be delegated', 'ask for a delegable one');
  }
  if (canDelegate && !parent.may_permit_delegation) {
    return refuse('GRANT_DEEPENS', 'the granter may not pass it on', 'drop canDelegate');
  }
  const bound = parent.expires_at;
  if (bound !== null && (ends === null || ends > bound)) {
    return refuse(
      'GRANT_WIDENS',
      'it would outlive its granter',
      `end it by ${bound.toISOString()}`,
    );
  }
  return undefined;
}

/**
 * Revocation writes a timestamp. There is no delete path, and the role has no DELETE.
 *
 * It answers with the timestamp this call wrote, or null when it wrote none
 * because the grant was already revoked or is not in this business. Callers
 * that only needed the write may ignore it; `grant.revoke` returns it.
 *
 * `now()` is when this transaction began. A revocation that waited on the
 * access lock behind a grant made after it began (C58: ending a person's
 * access while a grant to them commits) would otherwise be stamped before the
 * grant existed, which `grants_revoked_after_granted` refuses; it is stamped
 * no earlier than the grant.
 */
export async function revokeGrant(tx: TenantQuery, grantId: string): Promise<Date | null> {
  const rows = await tx.query<{ readonly revoked_at: Date }>(
    `update public.grants set revoked_at = greatest(now(), granted_at)
      where id = $1 and revoked_at is null returning revoked_at`,
    [grantId],
  );
  return rows[0]?.revoked_at ?? null;
}

function refuse(code: RefusalCode, reason: string, fix: string): Decision<never> {
  return { ok: false, refusal: refuseCommand(code, [], [reason, fix]) };
}
