// SPDX-License-Identifier: AGPL-3.0-only
//
// Purpose delegation: what an agent may do, computed on every call.
//
// A delegation is a recorded authorisation, not a permission set. It names an
// agent, the person whose authority it draws on, a purpose, and the
// collections and actions that purpose reaches. It carries no grant of its
// own, so there is nothing here to go stale (transaction contract,
// delegation).
//
// Four refusals, and the reason each is its own code rather than one shared
// denial.
//
// - `DELEGATION_EXCLUDES_DECISION` (I07). A person decides. A delegated agent
//   is refused on that ground, not as an ungranted scope, because "you may not
//   decide" and "nobody granted you this" send a caller to two different
//   places and only one of them is the truth.
// - `DELEGATION_OUT_OF_PURPOSE`. The purpose does not reach the call. Checked
//   before any grant is read, so an agent probing outside its purpose learns
//   nothing about what its person holds.
// - `DELEGATION_NARROWED` (I08). The purpose reaches the call and the
//   delegating person's live grants no longer cover it. This is the code the
//   ledger requires by name: substituting `SCOPE_NOT_GRANTED` here would say
//   the agent was never authorised, when what happened is that the authority
//   it was drawing on was taken away.
// - `DELEGATION_ALREADY_LIVE`. The agent already holds a live delegation for
//   this purpose. `delegations_one_live_per_purpose_idx` has always forbidden
//   the second row; before this it forbade it as a constraint violation, which
//   reached the caller as a 500 in process and a 503 `SERVICE_UNAVAILABLE`
//   from the served deployment, with the serving transaction aborted and so no
//   audit row for the attempt. A decision is not an outage: the duplicate is
//   read and refused here, and the index is never reached.
//
// A child delegation (AW-11, `mintChildDelegation`) adds two: its parent run
// out is `DELEGATION_EXPIRED`, withdrawn or handed back `DELEGATION_REVOKED`,
// each named at the child's next call because every call walks to the parent.
//
// A delegation never carries a key no agent may hold (#2649): never `decide`,
// `share` or `manage`, a money key, or a catalogue key no agent holds, the
// rule an agent credential keeps (`agentMayHold`, agent-credentials.ts).
// `decide` keeps its own `DELEGATION_EXCLUDES_DECISION`, first (I07). A mint
// asking any other such pair of its collections times actions, or a pair
// that is not key-shaped, is `DELEGATION_WIDENS` naming the pair, before a
// grant is read, whatever its person holds; `run` asked for one adds the
// ceiling's words. A child mint is a mint. Every call asks the rule again, so
// a row written before it answers `DELEGATION_OUT_OF_PURPOSE` on such a key.
//
// The intersection is the whole mechanism. `effectiveGrants` is asked, inside
// the serving transaction, what the *person* holds right now; the delegation
// only ever narrows that. So revoking the person's grant collapses the agent's
// authority on its next call, and no code path can widen it, because no code
// path here reads a permission the delegation stored.

import { randomUUID } from 'node:crypto';
import { refuseCommand, type CommandRefusal } from '../register.ts';
import type { TenantQuery } from '../tenancy/database.ts';
import { agentMayHold } from './agent-credentials.ts';
import { digestOf } from './credential-digest.ts';
import {
  configuredCredentialKeys,
  DERIVED_SCHEME,
  type CredentialKeysDecision,
} from './credential-keys.ts';
import {
  effectiveGrants,
  type Action,
  type Scope,
  type ScopeRequest,
  type Subject,
} from './grants.ts';

export type DelegationRefusalCode =
  | 'DELEGATION_EXCLUDES_DECISION'
  | 'DELEGATION_OUT_OF_PURPOSE'
  | 'DELEGATION_NARROWED'
  | 'DELEGATION_NOT_LIVE'
  | 'DELEGATION_WIDENS'
  | 'DELEGATION_ALREADY_LIVE'
  | 'DELEGATION_EXPIRED'
  | 'DELEGATION_REVOKED';

/** The same shape `grants.ts` returns, with this module's codes. Returned, never thrown. */
export type DelegationDecision<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly refusal: CommandRefusal<DelegationRefusalCode> };

/** The actions a delegation may carry. `decide` is not one of them (I07). */
export type DelegableAction = Exclude<Action, 'decide'>;

/**
 * The actions a collection carries in a delegation, where that is fewer than
 * every action. A delegation's reach is its collections times its actions, so
 * `run` is held to `write` (MP-6-2's `state revised`, ORCH34): an agent whose
 * person holds `run:write` may revise its run's state, and reaches nothing
 * else on `run`, since no other `run` key exists.
 */
const CEILING: Readonly<Record<string, readonly DelegableAction[]>> = { run: ['write'] };

/** A collection's own ceiling: never one it inherits, as `constructor` would from Object. */
const ceilingOf = (collection: string): readonly DelegableAction[] | undefined =>
  Object.hasOwn(CEILING, collection) ? CEILING[collection] : undefined;

const withinCeiling = (collection: string, action: string): boolean =>
  ceilingOf(collection)?.includes(action as DelegableAction) ?? true;

const ceilingWords = (collection: string): string =>
  `${collection} carries ${(ceilingOf(collection) ?? []).join(' and ')} only`;

/** A collection or an action as a key spells it: no `:` to move the split `agentMayHold` reads. */
const KEY_PART = /^[a-z][a-z0-9_]*$/u;

const keyShaped = (collection: string, action: string): boolean =>
  KEY_PART.test(collection) && KEY_PART.test(action);

/**
 * Whether an agent may hold `collection:action`: each part key-shaped, then
 * `agentMayHold`. Every pair is asked, the `run` ceiling's too: a pair the
 * ceiling would answer nothing on is still never written into a delegation.
 */
const agentMay = (collection: string, action: string): boolean =>
  keyShaped(collection, action) && agentMayHold(`${collection}:${action}`);

/** The first pair of these that `may` refuses, as `collection:action`. */
function firstPairNot(
  collections: readonly string[],
  actions: readonly string[],
  may: (collection: string, action: string) => boolean,
): string | undefined {
  for (const collection of collections) {
    const action = actions.find((one) => !may(collection, one));
    if (action !== undefined) return `${collection}:${action}`;
  }
  return undefined;
}

const NO_AGENT_KEY_FIX =
  'An agent never holds decide, share or manage, a money key, or a key the catalogue gives no ' +
  'agent: a person does that work, or narrow the purpose.';

/**
 * What a mint refuses from its own request, before any row or grant is read,
 * for a mint, a helper child and a pickup child alike (#2649). `decide` is
 * refused first, on its own ground (I07), so it is never reported as a key.
 * Then a pair that is not key-shaped, before anything looks a collection up;
 * then a collection its ceiling leaves none of the asked actions on, in the
 * ceiling's words, naming the pair no agent holds where there is one; then
 * any other pair no agent may hold. Each refusal is `DELEGATION_WIDENS`.
 */
function refusedAsAsked(
  collections: readonly string[],
  actions: readonly string[],
): DelegationDecision<never> | undefined {
  if (actions.includes('decide')) return decideRefused();
  const misshapen = firstPairNot(collections, actions, keyShaped);
  if (misshapen !== undefined) {
    return refuse('DELEGATION_WIDENS', `no agent holds ${misshapen}`, NO_AGENT_KEY_FIX);
  }
  const bare = collections.find((collection) =>
    actions.every((action) => !withinCeiling(collection, action)),
  );
  if (bare !== undefined) {
    const also = firstPairNot([bare], actions, agentMay);
    return also === undefined
      ? refuse(
          'DELEGATION_WIDENS',
          `${ceilingWords(bare)}, and the purpose asks for none of it`,
          'narrow the purpose, or grant the person that authority first',
        )
      : refuse(
          'DELEGATION_WIDENS',
          `no agent holds ${also}, and ${ceilingWords(bare)}`,
          NO_AGENT_KEY_FIX,
        );
  }
  const forbidden = firstPairNot(collections, actions, agentMay);
  return forbidden === undefined
    ? undefined
    : refuse('DELEGATION_WIDENS', `no agent holds ${forbidden}`, NO_AGENT_KEY_FIX);
}

/**
 * The one resource a delegation was minted for.
 *
 * `record` only, and mandatory. R5 is "R1's delegated agent, purpose-scoped to
 * one task": the purpose is a ceiling on *what*, not only on which collections
 * and actions. Record- or actor-scoped minting stays deferred, so this admits
 * no other kind rather than pretending to support one.
 */
export interface PurposeScope {
  readonly kind: 'record';
  readonly id: string;
}

export interface Delegation {
  readonly id: string;
  readonly agentActorId: string;
  /** The person whose live grants are the ceiling. Never a copy of them. */
  readonly delegatePersonId: string;
  readonly mintedByActorId: string;
  readonly purpose: string;
  readonly collections: readonly string[];
  readonly actions: readonly DelegableAction[];
  /** The task this delegation is for. Every call is intersected with it. */
  readonly purposeScope: PurposeScope;
  readonly expiresAt: Date;
  /** A child's parent (AW-11, depth one); null for a delegation minted at pickup. */
  readonly parentDelegationId: string | null;
}

export interface MintRequest {
  readonly agentActorId: string;
  readonly delegatePersonId: string;
  /** The authorising person's acting identity, not the requesting agent's. */
  readonly mintedByActorId: string;
  readonly purpose: string;
  readonly collections: readonly string[];
  readonly actions: readonly Action[];
  /** The picked-up task's record id. Mandatory: there is no unscoped purpose. */
  readonly purposeScope: PurposeScope;
  readonly expiresAt: Date;
  /**
   * Whose grants bound the mint, asked at `purposeScope`: Launch's, the
   * subjects its envelope counts (`launches.ts`). Absent, the delegating
   * person's alone, asked across the business, as pickup and a child mint ask.
   */
  readonly holders?: readonly Subject[];
}

export interface MintedDelegation {
  readonly delegation: Delegation;
  /**
   * Returned to the authorised caller. Only its digest is stored, so the
   * database alone cannot give it back. It is derived from the delegation's
   * fixed identity under the key named in `credential_key_id`, which is what
   * lets a pickup replay recompute it (`credential-keys.ts`).
   */
  readonly credential: string;
}

interface DelegationRow {
  readonly id: string;
  readonly agent_actor_id: string;
  readonly delegate_person_id: string;
  readonly minted_by_actor_id: string;
  readonly purpose: string;
  readonly collections: readonly string[];
  readonly actions: readonly DelegableAction[];
  readonly purpose_scope_kind: 'record';
  readonly purpose_scope_id: string;
  readonly expires_at: Date;
  readonly parent_delegation_id: string | null;
}

/** The columns `delegationOf` reads, in one place for every query that returns a delegation. */
const DELEGATION_COLUMNS = [
  'id',
  'agent_actor_id',
  'delegate_person_id',
  'minted_by_actor_id',
  'purpose',
  'collections',
  'actions',
  'purpose_scope_kind',
  'purpose_scope_id',
  'expires_at',
  'parent_delegation_id',
] as const;

/** `DELEGATION_COLUMNS` for a select list, qualified by `alias` when the query joins. */
function delegationColumns(alias?: string): string {
  return DELEGATION_COLUMNS.map((column) =>
    alias === undefined ? column : `${alias}.${column}`,
  ).join(', ');
}

const DECISION_FIX = 'A person decides. Propose the change and let one of them decide it.';

function refuse(
  code: DelegationRefusalCode,
  reason: string,
  fix: string,
): DelegationDecision<never> {
  return { ok: false, refusal: refuseCommand(code, [], [reason, fix]) };
}

const decideRefused = (): DelegationDecision<never> =>
  refuse('DELEGATION_EXCLUDES_DECISION', 'a delegation never carries decide', DECISION_FIX);

export { digestOf } from './credential-digest.ts';

function delegationOf(row: DelegationRow): Delegation {
  return {
    id: row.id,
    agentActorId: row.agent_actor_id,
    delegatePersonId: row.delegate_person_id,
    mintedByActorId: row.minted_by_actor_id,
    purpose: row.purpose,
    collections: row.collections,
    actions: row.actions,
    purposeScope: { kind: row.purpose_scope_kind, id: row.purpose_scope_id },
    expiresAt: row.expires_at,
    parentDelegationId: row.parent_delegation_id,
  };
}

/**
 * Mint one, against a person's recorded authorisation.
 *
 * The agent does not choose the person and cannot widen the purpose: both
 * arrive from the authorisation the person recorded, and every action asked
 * for is checked against what that person actually holds right now. A
 * delegation that asks for more than its person has is `DELEGATION_WIDENS`
 * here and would be narrowed on every call anyway — refusing at mint time
 * means the agent is told at the point it could still be fixed.
 */
export async function mintDelegation(
  tx: TenantQuery,
  request: MintRequest,
  keys: CredentialKeysDecision = configuredCredentialKeys(),
  // Set only by `mintChildDelegation`, after it has judged the parent.
  parentDelegationId: string | null = null,
): Promise<DelegationDecision<MintedDelegation>> {
  // Not a decision about the caller, so not a refusal code of this module.
  // The command layer answers `DEPENDENCY_NOT_LANDED` before it gets here;
  // reaching this line without a key is a fault in whoever called it.
  if (!keys.ok) throw new Error(`delegations: no delegation credential key: ${keys.problem}`);
  // Before any grant is read: the rule is the agent's, not the person's.
  const asked = refusedAsAsked(request.collections, request.actions);
  if (asked !== undefined) return asked;

  const holders = request.holders ?? [{ kind: 'person', id: request.delegatePersonId }];
  const scope: Scope =
    request.holders === undefined ? { kind: 'business', id: null } : request.purposeScope;
  for (const collection of request.collections) {
    // Every collection keeps an asked action here: `refusedAsAsked` refused one that did not.
    const actions = request.actions.filter((action) => withinCeiling(collection, action));
    for (const action of actions) {
      // Sequential on purpose: one transaction, one connection, and a refusal
      // that names the first pair the person does not hold.
      // oxlint-disable-next-line no-await-in-loop
      const held = await effectiveGrants(tx, holders, { collection, action, scope });
      if (held.length === 0) {
        return refuse(
          'DELEGATION_WIDENS',
          `the delegating person holds no live ${action} grant on ${collection}`,
          'narrow the purpose, or grant the person that authority first',
        );
      }
    }
  }

  // The one-live-per-purpose guard, read inside the serving transaction.
  //
  // The index key is `(business_id, agent_actor_id, purpose)` where
  // `revoked_at is null and settled_at is null` (0008:195). Two things follow
  // and both are load-bearing here. The key is the *purpose word*, not the
  // purpose scope, so a second mint for a sibling task under the same purpose
  // is the same duplicate; and the agent is in the key, so another agent
  // minting for the same work is not one. Expiry is **not** in the predicate,
  // so a delegation nobody settled goes on occupying the slot after it stops
  // permitting anything — which is what made R5's expired-lease recovery
  // unreachable.
  //
  // So: `for update` the blocking row, and split on whether it is still worth
  // anything. Still within its expiry, it is the agent's live authority and
  // this is a retry: refuse. Past its expiry, it is a spent authority nobody
  // closed, and settling it is the bookkeeping the index needs, done in this
  // same transaction so the insert below and the settle commit together.
  //
  // Settled rather than reused, deliberately. Reuse would hand back a
  // delegation still carrying the old credential and the old `expires_at`, so
  // the abandoned holder's credential would keep working against the fresh
  // hold — the recovery's whole point is that it does not. A new row also
  // leaves the abandoned authority legible afterwards instead of overwriting
  // it, which is what `task.read`'s projection shows beside the new hold.
  //
  // Expiry is judged after the row lock, on `clock_timestamp()`, not `now()`.
  // `now()` is when the transaction began, and a pickup that waited on its
  // locks past the expiry of the lease this delegation was minted with would
  // still see the delegation live and refuse the agent's own replacement.
  const blocking = await tx.query<{ readonly id: string }>(
    `select id from public.delegations
      where business_id = $1 and agent_actor_id = $2 and purpose = $3
        and revoked_at is null and settled_at is null
      for update`,
    [tx.businessId, request.agentActorId, request.purpose],
  );
  const held = blocking[0];
  if (held !== undefined) {
    const judged = await tx.query<{ readonly expired: boolean }>(
      `select (expires_at <= clock_timestamp()) as expired from public.delegations
        where business_id = $1 and id = $2`,
      [tx.businessId, held.id],
    );
    if (judged[0]?.expired !== true) {
      return refuse(
        'DELEGATION_ALREADY_LIVE',
        `this agent already holds a live delegation for the purpose ${request.purpose}`,
        'Use the credential already issued for it, or hand the work back so the delegation settles.',
      );
    }
    await settleDelegation(tx, held.id);
  }

  // The id is chosen here rather than by the database because the credential
  // is derived from it, and the digest has to be in the same insert.
  const id = randomUUID();
  const keyId = keys.keys.activeKeyId;
  const credential = keys.keys.derive(keyId, {
    businessId: tx.businessId,
    agentActorId: request.agentActorId,
    delegationId: id,
  });
  if (credential === undefined) throw new Error(`delegations: active key ${keyId} is not held`);
  const rows = await tx.query<DelegationRow>(
    `insert into public.delegations
       (business_id, id, agent_actor_id, delegate_person_id, minted_by_actor_id, purpose,
        collections, actions, purpose_scope_kind, purpose_scope_id, credential_hash, expires_at,
        credential_scheme, credential_key_id, parent_delegation_id)
     values ($1, $12, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $13, $14, $15)
     on conflict (business_id, agent_actor_id, purpose)
       where revoked_at is null and settled_at is null do nothing
     returning ${delegationColumns()}`,
    [
      tx.businessId,
      request.agentActorId,
      request.delegatePersonId,
      request.mintedByActorId,
      request.purpose,
      request.collections,
      request.actions,
      request.purposeScope.kind,
      request.purposeScope.id,
      digestOf(credential),
      request.expiresAt,
      id,
      DERIVED_SCHEME,
      keyId,
      parentDelegationId,
    ],
  );
  const written = rows[0];
  if (written === undefined) {
    // The read above holds a lock on a row that exists; it cannot lock one
    // that does not, so two transactions minting a first delegation for one
    // purpose can still both arrive here. `on conflict do nothing` lets the
    // loser learn that from an empty result instead of from a 23505, and the
    // answer is the same refusal the sequential duplicate gets.
    return refuse(
      'DELEGATION_ALREADY_LIVE',
      `this agent already holds a live delegation for the purpose ${request.purpose}`,
      'Use the credential already issued for it, or hand the work back so the delegation settles.',
    );
  }
  return { ok: true, value: { delegation: delegationOf(written), credential } };
}

/** What a parent's holder asks for when it hands part of its work to a helper (AW-11). */
export interface ChildMintRequest {
  /** The helper: another agent of the business, signed in as itself. */
  readonly agentActorId: string;
  readonly purpose: string;
  readonly collections: readonly string[];
  readonly actions: readonly Action[];
  readonly expiresAt: Date;
}

/**
 * One sub-delegation (AW-11): the parent's holder hands part of its work to a
 * helper that can do strictly less.
 *
 * The parent is re-read under a share lock, never taken from the caller, so a
 * revocation in flight either lands first and is named here or waits for this
 * transaction. Creating a child is `run:write` inside the parent's delegation.
 * The child draws on the parent's person, authoriser and record; its
 * operation set is a strict subset of the parent's, which the application
 * role holds too (0100), and the ordinary mint then checks the person's live
 * grants. Depth one: a child mints nothing. `parent` must be the caller's
 * own, resolved from its credential in this transaction (`resolveDelegation`):
 * this function re-reads the row by id and cannot tell whose it is.
 */
export async function mintChildDelegation(
  tx: TenantQuery,
  parent: Delegation,
  request: ChildMintRequest,
  keys: CredentialKeysDecision = configuredCredentialKeys(),
): Promise<DelegationDecision<MintedDelegation>> {
  if (request.actions.includes('decide')) return decideRefused();
  if (parent.parentDelegationId !== null) {
    return refuse(
      'DELEGATION_WIDENS',
      'a child delegation delegates no further: depth one',
      'hand the work back to the parent, which may delegate it',
    );
  }
  // Before the parent or its person's authority is read (Sol S2655-3).
  const asked = refusedAsAsked(request.collections, request.actions);
  if (asked !== undefined) return asked;
  const held = await parentStanding(tx, parent.id, 'for share');
  if (!held.ok) return held;
  const reach = await checkDelegatedAuthority(tx, held.value, {
    collection: 'run',
    action: 'write',
    scope: held.value.purposeScope,
  });
  if (!reach.ok) return reach;
  return await mintUnder(tx, held.value, request, keys);
}

/**
 * The pickup's delegation under a taken launch's (#2178): a child of the
 * launch's, so a revocation or lapse of the launch ends the run with it. It is
 * the launch's own work, not a hand-off to a helper, so it asks no `run:write`
 * of the parent; it is strictly narrower, on the parent's person, authoriser
 * and task, and ends no later than the parent. Its collections are those
 * asked that the launch carries; the person who approved the plan must be the
 * one who launched it, whose authority the lease is judged on.
 */
export async function mintPickupChild(
  tx: TenantQuery,
  parentId: string,
  request: ChildMintRequest & {
    readonly delegatePersonId: string;
    readonly mintedByActorId: string;
    /** The task the claimed work is on, which must be the launch's own. */
    readonly taskId: string;
  },
  keys: CredentialKeysDecision = configuredCredentialKeys(),
): Promise<DelegationDecision<MintedDelegation>> {
  // As asked, before the launch's collections narrow it (Sol S2655-2): a pair
  // no agent may hold is refused, never quietly dropped.
  const asked = refusedAsAsked(request.collections, request.actions);
  if (asked !== undefined) return asked;
  const held = await parentStanding(tx, parentId, 'for share');
  if (!held.ok) return held;
  const parent = held.value;
  if (parent.purposeScope.id !== request.taskId) {
    return refuse(
      'DELEGATION_OUT_OF_PURPOSE',
      'this work is on a task the launch does not name: it was not claimed',
      'pick up only the plan on the launched task',
    );
  }
  if (
    parent.delegatePersonId !== request.delegatePersonId ||
    parent.mintedByActorId !== request.mintedByActorId
  ) {
    return refuse(
      'DELEGATION_OUT_OF_PURPOSE',
      'the launch was opened by someone other than the person who approved this plan',
      'ask the person who approved the plan to launch it',
    );
  }
  if (parent.parentDelegationId !== null || request.expiresAt > parent.expiresAt) {
    return refuse(
      'DELEGATION_WIDENS',
      'a pickup under a launch ends no later than the launch, one level deep',
      'take the launch again, or ask the owner to launch it again',
    );
  }
  const collections = request.collections.filter((name) => parent.collections.includes(name));
  if (collections.length === 0) {
    return refuse(
      'DELEGATION_WIDENS',
      'the launch carries none of the collections this pickup asks for',
      'ask only for what the launch carries',
    );
  }
  return await mintUnder(tx, parent, { ...request, collections }, keys);
}

/** A child of `parent`, judged standing by the caller: strictly narrower, on the parent's person and task. */
async function mintUnder(
  tx: TenantQuery,
  parent: Delegation,
  request: ChildMintRequest,
  keys: CredentialKeysDecision,
): Promise<DelegationDecision<MintedDelegation>> {
  if (!strictlyNarrower(request, parent)) {
    return refuse(
      'DELEGATION_WIDENS',
      "a child's operation set is a strict subset of its parent's",
      'ask for fewer collections or actions than the parent holds',
    );
  }
  return await mintDelegation(
    tx,
    {
      agentActorId: request.agentActorId,
      delegatePersonId: parent.delegatePersonId,
      mintedByActorId: parent.mintedByActorId,
      purpose: request.purpose,
      collections: request.collections,
      actions: request.actions,
      purposeScope: parent.purposeScope,
      expiresAt: request.expiresAt,
    },
    keys,
    parent.id,
  );
}

const within = (asked: readonly string[], of: readonly string[]): boolean =>
  asked.every((item) => of.includes(item));

/** Every collection and action the parent's, and at least one of the two fewer. */
const strictlyNarrower = (child: ChildMintRequest, parent: Delegation): boolean =>
  within(child.collections, parent.collections) &&
  within(child.actions, parent.actions) &&
  !(within(parent.collections, child.collections) && within(parent.actions, child.actions));

const PARENT_FIX = 'the work this helper was given has ended; hand back what it has';

/**
 * SQL that holds while the delegation aliased `d` stands: not revoked, handed
 * back or expired, nor its parent (children go one level deep), as
 * `checkDelegatedAuthority` asks at each of a child's calls. For what a read
 * lists or offers and what an assignment accepts, and for a lease's
 * re-check after its lock wait, judged at the instant read after the locks
 * (#2195); a call still asks `checkDelegatedAuthority` at its start.
 */
export const delegationStandsAt = (
  clock: string,
): string => `(d.revoked_at is null and d.settled_at is null and d.expires_at > ${clock}
   and (d.parent_delegation_id is null
        or exists (select 1 from public.delegations stands_parent
                    where stands_parent.business_id = d.business_id
                      and stands_parent.id = d.parent_delegation_id
                      and stands_parent.revoked_at is null and stands_parent.settled_at is null
                      and stands_parent.expires_at > ${clock})))`;

/** Judged as the statement starts, so a read after a lock wait sees an expiry during it. */
export const DELEGATION_STANDS: string = delegationStandsAt('statement_timestamp()');

/**
 * `DELEGATION_STANDS` on the clock as it is evaluated, not the statement's
 * start: for a write that may wait on a lock within the statement, so an
 * expiry during the wait counts.
 */
export const DELEGATION_STANDS_AT_CHECK: string = delegationStandsAt('clock_timestamp()');

/**
 * A child's parent as it stands in this transaction (the U6 fallback: the row,
 * never a token's claims), its expiry judged on the statement's clock, as
 * `resolveDelegation` judges the child's: a call that waited on a lock sees a
 * parent that expired during the wait as expired. Precedence as
 * `resolveDelegation`'s: settled, then expired, then the recorded revocation
 * cause. The holder presented a live
 * child credential, so the parent's state is named, not folded into
 * `DELEGATION_NOT_LIVE`; a parent this business cannot see is that.
 */
const PARENT_ROW = 'select 1 from public.delegations where business_id = $1 and id = $2';

/**
 * The instant an expiry is judged at: `clock_timestamp()` for every live check,
 * `now()` (the transaction's start) only for the narrowed late-report lookup,
 * which must agree with the live answer before it (#1030).
 */
type ExpiryClock = 'clock_timestamp()' | 'now()';

type ParentRow = DelegationRow & {
  readonly settled: boolean;
  readonly expired: boolean;
  readonly cause: RevocationCause | null;
  readonly revoked: boolean;
};

export async function parentStanding(
  tx: TenantQuery,
  parentId: string,
  lock: 'for share' | '',
  clock: ExpiryClock = 'clock_timestamp()',
): Promise<DelegationDecision<Delegation>> {
  // Locked alone first: a locking select computes its columns before it waits.
  if (lock !== '') await tx.query(`${PARENT_ROW} ${lock}`, [tx.businessId, parentId]);
  const rows = await tx.query<ParentRow>(
    `select ${delegationColumns()}, settled_at is not null as settled,
            expires_at <= ${clock} as expired, revoked_at is not null as revoked,
            revocation_cause as cause
       from public.delegations where business_id = $1 and id = $2`,
    [tx.businessId, parentId],
  );
  const found = rows[0];
  if (found === undefined) {
    return refuse(
      'DELEGATION_NOT_LIVE',
      'no live delegation answers as this parent',
      'ask the authorising person for a current delegation',
    );
  }
  if (found.settled) {
    return refuse('DELEGATION_REVOKED', 'the parent delegation was handed back', PARENT_FIX);
  }
  if (found.expired) {
    return refuse(
      'DELEGATION_EXPIRED',
      'the parent delegation minted at pickup has run out',
      PARENT_FIX,
    );
  }
  if (found.revoked) {
    return found.cause === 'authority_lost'
      ? refuse(
          'DELEGATION_NARROWED',
          'the authority the parent delegation drew on was removed from its delegating person',
          'the authority this delegation draws on was revoked or narrowed; ask for it again',
        )
      : refuse('DELEGATION_REVOKED', 'the parent delegation was withdrawn', PARENT_FIX);
  }
  return { ok: true, value: delegationOf(found) };
}

/**
 * The delegation a presented credential names, if it is live right now.
 *
 * Looked up by agent and digest together, so a credential minted for one agent
 * cannot be presented by another. Expiry, revocation and settlement are read
 * from the row rather than trusted from the caller's clock.
 *
 * I08 (minimum contract 8.2 case 6, root ruling R-B). A delegation revoked
 * because its person lost the authority it drew on answers
 * `DELEGATION_NARROWED`, not `DELEGATION_NOT_LIVE`. The cause is the one the
 * revoking transaction recorded (`revocation_cause`, 0023), never the request
 * and never the person's grants as they read now. It is reached only through
 * the row this business, this authenticated agent and this credential digest
 * already bind, and it permits nothing: the refusal is all it changes.
 *
 * Expiry is judged on the clock as this statement runs, not the
 * transaction's start: a caller that resolves again after a lock wait sees a
 * delegation that expired during the wait as expired (#443).
 *
 * Precedence when more than one terminal fact holds: settled, then expired,
 * then the recorded revocation cause. A settled or naturally expired
 * credential is `DELEGATION_NOT_LIVE` whatever else happened to it, and so is
 * an explicit revocation, a retirement by cancellation or supersession, and a
 * revocation recorded before 0023 with no cause.
 */
export async function resolveDelegation(
  tx: TenantQuery,
  agentActorId: string,
  credential: string,
): Promise<DelegationDecision<Delegation>> {
  return await resolveAt(tx, agentActorId, credential, 'clock_timestamp()');
}

/** `resolveDelegation` with expiry judged at `clock`, a SQL instant. */
async function resolveAt(
  tx: TenantQuery,
  agentActorId: string,
  credential: string,
  clock: ExpiryClock,
): Promise<DelegationDecision<Delegation>> {
  const rows = await tx.query<
    DelegationRow & { readonly live: boolean; readonly narrowed: boolean }
  >(
    `select ${delegationColumns()},
            (revoked_at is null and settled_at is null and expires_at > ${clock}) as live,
            (revoked_at is not null and settled_at is null and expires_at > ${clock}
             and revocation_cause = 'authority_lost') as narrowed
       from public.delegations
      where business_id = $1 and agent_actor_id = $2 and credential_hash = $3`,
    [tx.businessId, agentActorId, digestOf(credential)],
  );
  const found = rows[0];
  if (found?.live === true) return { ok: true, value: delegationOf(found) };
  if (found?.narrowed === true) {
    // A constant: no grant, time or person is named, and the credential is not.
    return refuse(
      'DELEGATION_NARROWED',
      'the authority this delegation drew on was removed from its delegating person',
      'the authority this delegation draws on was revoked or narrowed; ask for it again',
    );
  }
  // One refusal for unknown, expired, revoked and settled. Telling them
  // apart tells a caller holding a stolen credential which of those it is.
  return refuse(
    'DELEGATION_NOT_LIVE',
    'no live delegation answers to that credential',
    'ask the authorising person for a current delegation',
  );
}

/**
 * The delegation a presented credential named, once it has stopped being live.
 *
 * Read-only, and it permits nothing. It exists for one caller: the agent
 * entry's evidence-only handback intake (TRANSACTION-CONTRACT T4), which keeps
 * a report produced under a delegation that was since settled, revoked,
 * narrowed by authority loss or naturally expired. The row is reached through
 * the same binding `resolveDelegation` uses (this business, this
 * authenticated agent, this credential digest) and only when that binding
 * answers to no live delegation, so it never stands in for
 * `resolveDelegation` and never widens what a live credential reaches. What
 * it returns is an identity to bind a historical lease to, not an authority.
 *
 * `refusal` is the code `resolveDelegation` answered, and the row has to be
 * the one that answer came from. `DELEGATION_NARROWED` here is only R-B's
 * durable cause: revoked for `authority_lost`, unsettled and unexpired,
 * exactly the `narrowed` predicate above. Each test reads the clock that can
 * only agree with the answer `resolveDelegation` gave earlier in this
 * transaction: unexpired on the transaction's start, which is no later than
 * that answer, and expired on the statement's clock, which is no earlier, so
 * an expiry the caller waited across, or one passing between the two
 * statements, never loses the report. A live delegation whose person has
 * since lost a grant, by expiry as much as by revocation, answers the same
 * code from `checkDelegatedAuthority`; it is still live, so it is not
 * historical, nothing is returned for it here, and `resolveNarrowedDelegation`
 * is its own question.
 */
export async function resolveHistoricalDelegation(
  tx: TenantQuery,
  agentActorId: string,
  credential: string,
  refusal: 'DELEGATION_NOT_LIVE' | 'DELEGATION_NARROWED',
): Promise<{ readonly id: string } | undefined> {
  const ended =
    refusal === 'DELEGATION_NARROWED'
      ? `revoked_at is not null and settled_at is null and expires_at > now()
         and revocation_cause = 'authority_lost'`
      : `(revoked_at is not null or settled_at is not null or expires_at <= clock_timestamp())`;
  const rows = await tx.query<{ readonly id: string }>(
    `select id from public.delegations
      where business_id = $1 and agent_actor_id = $2 and credential_hash = $3 and ${ended}`,
    [tx.businessId, agentActorId, digestOf(credential)],
  );
  const found = rows[0];
  return found === undefined ? undefined : { id: found.id };
}

/**
 * The live delegation a presented credential names, when what it draws on no
 * longer covers `request`.
 *
 * The other half of T4 line 76's "narrowed agent". A person's grant can reach
 * its `expires_at` while the delegation minted against it at pickup runs to
 * the lease's end, and passing time writes no `revoked_at` and no
 * `authority_lost`, so `resolveHistoricalDelegation` finds nothing. Here the
 * credential is resolved as live through `resolveDelegation`'s own binding
 * (this business, this authenticated agent, this digest), and then asked
 * `checkDelegatedAuthority` for exactly `request`. The identity comes back only
 * when that check refuses with `DELEGATION_NARROWED`, which it reaches only
 * after the decision exclusion, the purpose's collection and action, and the
 * one-task ceiling have passed: the purpose reaches this record, and the
 * person's grants no longer cover it. The caller's refusal code is not
 * consulted; it is recomputed.
 *
 * The credential's expiry is judged on the transaction's start, which is no
 * later than the live answer `resolveDelegation` gave earlier in this
 * transaction, so an expiry passing between the two statements never loses
 * the report: the same rule `resolveHistoricalDelegation` keeps.
 *
 * Read-only, like its sibling, and it permits nothing. The delegation stays
 * live and unrevoked; nothing is recorded for it, and nothing it answers
 * changes what the credential reaches.
 */
export async function resolveNarrowedDelegation(
  tx: TenantQuery,
  agentActorId: string,
  credential: string,
  request: ScopeRequest,
): Promise<{ readonly id: string } | undefined> {
  const resolved = await resolveAt(tx, agentActorId, credential, 'now()');
  if (!resolved.ok) return undefined;
  const reach = await checkDelegatedAuthority(tx, resolved.value, request, 'now()');
  if (reach.ok || reach.refusal.code !== 'DELEGATION_NARROWED') return undefined;
  return { id: resolved.value.id };
}

/**
 * This agent's own live delegation, by its id: unexpired at the statement's
 * clock, unrevoked and unsettled. `delegationId` must already be a UUID.
 *
 * A pickup's replay, whose lost response carried the credential, has only the
 * id its receipt names to reach the delegation by (root ruling 6).
 */
export async function resolveLiveById(
  tx: TenantQuery,
  agentActorId: string,
  delegationId: string,
): Promise<Delegation | undefined> {
  const rows = await tx.query<DelegationRow>(
    `select ${delegationColumns('d')}
       from public.delegations d
      where d.business_id = $1 and d.agent_actor_id = $2 and d.id = $3
        and d.revoked_at is null and d.settled_at is null and d.expires_at > statement_timestamp()`,
    [tx.businessId, agentActorId, delegationId],
  );
  const row = rows[0];
  return row === undefined ? undefined : delegationOf(row);
}

/**
 * This agent's settled delegation, through the lease it settled and the
 * credential it was minted with: unexpired at the statement's clock and
 * unrevoked. `leaseId` must already be a UUID.
 *
 * A handback settles its own delegation, so its replay cannot resolve the
 * credential as live; this is the binding it is released to instead.
 */
export async function resolveSettledByLease(
  tx: TenantQuery,
  agentActorId: string,
  leaseId: string,
  credential: string,
): Promise<Delegation | undefined> {
  const rows = await tx.query<DelegationRow>(
    `select ${delegationColumns('d')}
       from public.delegations d
       join public.leases l on l.business_id = d.business_id and l.delegation_id = d.id
      where d.business_id = $1 and d.agent_actor_id = $2 and l.id = $3
        and d.credential_hash = $4
        and d.revoked_at is null and d.settled_at is not null
        and d.expires_at > statement_timestamp()`,
    [tx.businessId, agentActorId, leaseId, digestOf(credential)],
  );
  const row = rows[0];
  return row === undefined ? undefined : delegationOf(row);
}

/**
 * What this delegation permits for this call, right now.
 *
 * Order matters and is the point. The decision exclusion first, so it is never
 * reported as something else. The purpose next, so an out-of-purpose probe
 * reads no grant. The person's live grants last, and their absence is
 * `DELEGATION_NARROWED` by name.
 */
/** Whether this delegation is one a Launch minted (`launches.ts`), and not a pickup's. */
export async function isLaunchDelegation(tx: TenantQuery, delegationId: string): Promise<boolean> {
  const rows = await tx.query(
    'select 1 from public.task_launches where business_id = $1 and delegation_id = $2',
    [tx.businessId, delegationId],
  );
  return rows.length > 0;
}

/**
 * Whose grants a delegation draws on: its person's and, for a Launch's, the
 * acting identity it was minted on, the subjects that mint asked (`holders`).
 * A helper stands on its parent's, whose person and minting actor it carries.
 * Every other delegation stands on its person alone. What a check asks of
 * these, a write that rests on it holds (`holdCoveringGrants`), so revoking
 * any of them waits for the write. The minting identity's grants count only
 * while it is active (`whileActive`, owner decision on #804, #1499): each
 * check reads that in its own statement, so a write that asks again after its
 * last wait is refused by a deactivation that committed during it.
 */
export async function delegatingSubjects(
  tx: TenantQuery,
  delegation: Pick<
    Delegation,
    'id' | 'delegatePersonId' | 'mintedByActorId' | 'parentDelegationId'
  >,
): Promise<readonly Subject[]> {
  const person = { kind: 'person', id: delegation.delegatePersonId } as const;
  const root = delegation.parentDelegationId ?? delegation.id;
  if (!(await isLaunchDelegation(tx, root))) return [person];
  return [person, { kind: 'actor', id: delegation.mintedByActorId, whileActive: true }];
}

/**
 * A delegated call's question: the resource its purpose is checked on and, when the key is held
 * at another scope, where the delegating person's grant is asked. A client's questionnaire key
 * is held at the client's party scope while the delegation is minted for its record (#2715).
 */
export interface DelegatedRequest extends ScopeRequest {
  readonly grantScope?: ScopeRequest['scope'];
}

export async function checkDelegatedAuthority(
  tx: TenantQuery,
  delegation: Delegation,
  request: DelegatedRequest,
  clock: ExpiryClock = 'clock_timestamp()',
): Promise<DelegationDecision<readonly string[]>> {
  if (request.action === 'decide') {
    return refuse(
      'DELEGATION_EXCLUDES_DECISION',
      `the purpose ${delegation.purpose} does not carry decide, and no purpose does`,
      DECISION_FIX,
    );
  }
  // A row minted before #2649 may name such a key; it reaches nothing on it.
  if (!agentMay(request.collection, request.action)) {
    return refuse(
      'DELEGATION_OUT_OF_PURPOSE',
      `no purpose reaches ${request.collection}:${request.action} for an agent`,
      NO_AGENT_KEY_FIX,
    );
  }
  if (!delegation.collections.includes(request.collection)) {
    return refuse(
      'DELEGATION_OUT_OF_PURPOSE',
      `the purpose ${delegation.purpose} does not reach ${request.collection}`,
      'ask the authorising person for a delegation whose purpose covers it',
    );
  }
  if (!withinCeiling(request.collection, request.action)) {
    return refuse(
      'DELEGATION_OUT_OF_PURPOSE',
      `the purpose ${delegation.purpose} reaches ${ceilingWords(request.collection)}`,
      'ask the authorising person for a delegation whose purpose covers it',
    );
  }
  if (!delegation.actions.includes(request.action as DelegableAction)) {
    return refuse(
      'DELEGATION_OUT_OF_PURPOSE',
      `the purpose ${delegation.purpose} does not carry ${request.action}`,
      'ask the authorising person for a delegation whose purpose covers it',
    );
  }
  // The one-task ceiling. The person's own grant is ordinarily business-wide,
  // so without this a call on a sibling task reaches the same grant and passes
  // exactly as a call on the picked-up task does. `exactly` is the word: a
  // business- or party-scoped request under a delegation is outside it too,
  // because a delegation narrower than its person cannot answer wider than the
  // resource it was minted for.
  const scoped = delegation.purposeScope;
  if (request.scope.kind !== scoped.kind || request.scope.id !== scoped.id) {
    return refuse(
      'DELEGATION_OUT_OF_PURPOSE',
      // The delegation's own scope only: the presented resource is not echoed,
      // so a foreign, a fabricated and a same-business id answer alike (root
      // ruling 2).
      `the purpose ${delegation.purpose} is scoped to ${scoped.kind} ${scoped.id}, ` +
        'and this call is for another resource',
      'ask the authorising person for a delegation minted for that record',
    );
  }

  // A child's call is its parent's call too (AW-11): the parent is re-read
  // here, in the serving transaction, and asked the same question, so its
  // expiry, revocation or narrowing bites at the child's next call.
  if (delegation.parentDelegationId !== null) {
    const parent = await parentStanding(tx, delegation.parentDelegationId, '', clock);
    return parent.ok ? await checkDelegatedAuthority(tx, parent.value, request, clock) : parent;
  }

  const held = await effectiveGrants(tx, await delegatingSubjects(tx, delegation), {
    ...request,
    scope: request.grantScope ?? request.scope,
  });
  if (held.length === 0) {
    return refuse(
      'DELEGATION_NARROWED',
      `the delegating person holds no live grant for ${request.action} on ` +
        `${request.collection}; this delegation is narrowed to what they hold`,
      'the authority this delegation draws on was revoked or narrowed; ask for it again',
    );
  }
  return { ok: true, value: held.map((grant) => grant.id) };
}

/**
 * Why a delegation was revoked, recorded by the transaction that revoked it
 * (0023). `authority_lost` is a `grant.revoke` that left the delegating person
 * without the authority the delegation draws on; `delegation_revoked` is an
 * explicit `delegation.revoke`; `work_retired` is cancellation or
 * supersession ending the work it was issued for. Expiry and settlement are
 * their own columns and never a revocation.
 */
export type RevocationCause = 'authority_lost' | 'delegation_revoked' | 'work_retired';

/**
 * Revocation writes a timestamp and its cause, once. There is no delete path,
 * and the role has no DELETE.
 *
 * A settled delegation is already not live, so it is not revoked a second way,
 * and an already revoked one keeps the cause its first revocation recorded:
 * the first terminal write wins, which is the explicit precedence when two
 * transitions reach one delegation.
 * The answer is the timestamp this call wrote, or null when it wrote none.
 *
 * A revocation takes no task back: a task handed to an agent names the agent
 * itself, not a delegation, and stays assigned until a person changes it
 * (`task.assign`, Assign to AI).
 */
export async function revokeDelegation(
  tx: TenantQuery,
  delegationId: string,
  // A direct call with no cause is an explicit revocation: only the two
  // runtime transitions name another, and each names it.
  cause: RevocationCause = 'delegation_revoked',
): Promise<Date | null> {
  const rows = await tx.query<{ readonly revoked_at: Date }>(
    // No earlier than the delegation itself, as `revokeGrant` stamps a grant:
    // a revocation that waited on a lock behind it began before it existed.
    `update public.delegations set revoked_at = greatest(now(), granted_at), revocation_cause = $3
      where business_id = $1 and id = $2 and revoked_at is null and settled_at is null
      returning revoked_at`,
    [tx.businessId, delegationId, cause],
  );
  return rows[0]?.revoked_at ?? null;
}

/** Handback settles a delegation: it stops permitting work without being a revocation. */
export async function settleDelegation(tx: TenantQuery, delegationId: string): Promise<void> {
  await tx.query(
    `update public.delegations set settled_at = now()
      where business_id = $1 and id = $2 and settled_at is null`,
    [tx.businessId, delegationId],
  );
}
