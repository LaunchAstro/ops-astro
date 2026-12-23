// SPDX-License-Identifier: AGPL-3.0-only
//
// The world the delegation-key suites share: one business, Ada holding every
// key the proofs mint or ask, Bo holding none, two agents and one task. Its
// helpers mint, count and ask through the real authority code. Every name and
// id is made up.

import { randomUUID } from 'node:crypto';
import {
  checkDelegatedAuthority,
  mintChildDelegation,
  mintDelegation,
  mintPickupChild,
  type Delegation,
  type DelegationDecision,
  type MintRequest,
} from '../../packages/core-records/src/authority/delegations.ts';
import { type Action } from '../../packages/core-records/src/authority/grants.ts';
import { installTaskSpine } from '../../packages/core-records/src/tasks/install.ts';
import { createFreshDatabase, type FreshDatabase } from '../support/fresh-database.ts';
import {
  insertActor,
  insertAgentActor,
  insertBusiness,
  insertMembership,
  insertPerson,
} from './fixture.ts';
import { seedGrant } from '../support/as-owner.ts';

/** What Ada holds over the whole business: every key the proofs mint or ask. */
const ADA_HOLDS: readonly (readonly [string, Action])[] = [
  ['task', 'read'],
  ['task', 'comment'],
  ['task', 'write'],
  ['task', 'share'],
  ['run', 'write'],
  ['record', 'write'],
  ['record', 'manage'],
  ['billing', 'read'],
  ['billing', 'manage'],
  ['chat', 'comment'],
];

export interface KeysWorld {
  readonly db: FreshDatabase;
  readonly business: string;
  readonly ada: string;
  readonly adaActor: string;
  readonly bo: string;
  readonly boActor: string;
  readonly task: string;
  readonly agent: string;
  readonly helper: string;
}

export async function buildKeysWorld(): Promise<KeysWorld> {
  const db = await createFreshDatabase({ part: 'l2' });
  const business = await insertBusiness(db.app, 'alpha');
  return await db.app.withBusiness(business, async (tx) => {
    const ada = await insertPerson(tx, 'Ada');
    const adaActor = await insertActor(tx, ada);
    await insertMembership(tx, ada);
    const bo = await insertPerson(tx, 'Bo');
    const boActor = await insertActor(tx, bo);
    await insertMembership(tx, bo);
    const agent = await insertAgentActor(tx);
    const helper = await insertAgentActor(tx);
    for (const [collection, action] of ADA_HOLDS) {
      // oxlint-disable-next-line no-await-in-loop -- one transaction, one connection
      const issued = await seedGrant(tx, {
        subject: { kind: 'person', id: ada },
        scope: { kind: 'business', id: null },
        collection,
        action,
        parentGrantId: null,
        grantedByActorId: adaActor,
      });
      if (!issued.ok) throw new Error(`fixture: ${collection}:${action} ${issued.refusal.code}`);
    }
    const spine = await installTaskSpine(tx);
    const task = randomUUID();
    await tx.query(
      'insert into records (business_id, id, record_type_id, data) values ($1, $2, $3, $4)',
      [business, task, spine.taskTypeId, { title: 'made-up work' }],
    );
    return { db, business, ada, adaActor, bo, boActor, task, agent, helper };
  });
}

type Mint = (request: MintRequest) => ReturnType<typeof mintDelegation>;
type MintAs = (
  collections: readonly string[],
  actions: readonly Action[],
) => ReturnType<typeof mintDelegation>;

export type MintHow = 'mint' | 'helper' | 'pickup';

export interface KeysHelpers {
  readonly asking: (
    collections: readonly string[],
    actions: readonly Action[],
    by?: { readonly person: string; readonly actor: string },
  ) => MintRequest;
  readonly delegationsOf: (actorId: string) => Promise<number>;
  readonly mint: Mint;
  readonly preRuleRow: (
    collections: readonly string[],
    actions: readonly Action[],
    of?: { readonly agentId: string; readonly parentId: string | null },
  ) => Promise<Delegation>;
  readonly ask: (
    delegation: Delegation,
    collection: string,
    action: Action,
  ) => Promise<DelegationDecision<readonly string[]>>;
  readonly MINTS: Readonly<Record<MintHow, MintAs>>;
}

/** The helpers, each reading the world as it stands when called. */
// oxlint-disable-next-line max-lines-per-function -- the suites' helpers, one closure
export function keysHelpers(world: () => KeysWorld): KeysHelpers {
  const asking = (
    collections: readonly string[],
    actions: readonly Action[],
    by?: { readonly person: string; readonly actor: string },
  ): MintRequest => {
    const w = world();
    const who = by ?? { person: w.ada, actor: w.adaActor };
    return {
      agentActorId: w.agent,
      delegatePersonId: who.person,
      mintedByActorId: who.actor,
      purpose: `p_${randomUUID().slice(0, 8)}`,
      collections,
      actions,
      purposeScope: { kind: 'record', id: w.task },
      expiresAt: new Date(Date.now() + 3_600_000),
    };
  };

  const delegationsOf = async (actorId: string): Promise<number> => {
    const [row] = await world().db.admin.execute<{ readonly n: number }>(
      'select count(*)::int as n from public.delegations where agent_actor_id = $1',
      [actorId],
    );
    return row?.n ?? 0;
  };

  const mint: Mint = async (request) =>
    await world().db.app.withBusiness(
      world().business,
      async (tx) => await mintDelegation(tx, request),
    );

  /**
   * A row written before #2649: a delegation's operation set is fixed at mint
   * (a trigger), so the owner inserts it beside a real minted one, copying its
   * key columns, with the wider set and a credential nobody holds.
   */
  const preRuleRow = async (
    collections: readonly string[],
    actions: readonly Action[],
    of?: { readonly agentId: string; readonly parentId: string | null },
  ): Promise<Delegation> => {
    const into = of ?? { agentId: world().agent, parentId: null };
    const template = await mint(asking(['task'], ['read']));
    if (!template.ok) throw new Error(`fixture: ${template.refusal.code}`);
    const id = randomUUID();
    const purpose = `old_${randomUUID().slice(0, 8)}`;
    await world().db.admin.execute(
      `insert into public.delegations
       (business_id, id, agent_actor_id, delegate_person_id, minted_by_actor_id, purpose,
        collections, actions, purpose_scope_kind, purpose_scope_id, credential_hash, expires_at,
        credential_scheme, credential_key_id, parent_delegation_id)
     select business_id, $2, $3, delegate_person_id, minted_by_actor_id, $4, $5, $6,
            purpose_scope_kind, purpose_scope_id, md5(random()::text) || md5(random()::text),
            expires_at, credential_scheme, credential_key_id, $7
       from public.delegations where id = $1`,
      [
        template.value.delegation.id,
        id,
        into.agentId,
        purpose,
        collections,
        actions,
        into.parentId,
      ],
    );
    return {
      ...template.value.delegation,
      id,
      agentActorId: into.agentId,
      purpose,
      collections,
      actions: actions as Delegation['actions'],
      parentDelegationId: into.parentId,
    };
  };

  const ask = async (delegation: Delegation, collection: string, action: Action) =>
    await world().db.app.withBusiness(
      world().business,
      async (tx) =>
        await checkDelegatedAuthority(tx, delegation, {
          collection,
          action,
          scope: { kind: 'record', id: world().task },
        }),
    );

  /** A live launch, for the child mints. */
  const launched = async (): Promise<Delegation> => {
    const launch = await mint(asking(['task', 'run'], ['read', 'comment', 'write']));
    if (!launch.ok) throw new Error(`fixture: ${launch.refusal.code}`);
    return launch.value.delegation;
  };

  const helperChild: MintAs = async (collections, actions) => {
    const parent = await launched();
    return await world().db.app.withBusiness(
      world().business,
      async (tx) =>
        await mintChildDelegation(tx, parent, {
          agentActorId: world().helper,
          purpose: `child_${randomUUID().slice(0, 8)}`,
          collections,
          actions,
          expiresAt: new Date(Date.now() + 1_800_000),
        }),
    );
  };

  const pickupChild: MintAs = async (collections, actions) => {
    const parent = await launched();
    const w = world();
    return await w.db.app.withBusiness(
      w.business,
      async (tx) =>
        await mintPickupChild(tx, parent.id, {
          agentActorId: w.helper,
          purpose: `pick_${randomUUID().slice(0, 8)}`,
          collections,
          actions,
          expiresAt: new Date(Date.now() + 1_800_000),
          delegatePersonId: w.ada,
          mintedByActorId: w.adaActor,
          taskId: w.task,
        }),
    );
  };

  /** The three ways a delegation is minted, each asked the same request. */
  const MINTS: Readonly<Record<MintHow, MintAs>> = {
    mint: async (collections, actions) => await mint(asking(collections, actions)),
    helper: helperChild,
    pickup: pickupChild,
  };

  return { asking, delegationsOf, mint, preRuleRow, ask, MINTS };
}

export const EVERY_MINT: readonly MintHow[] = ['mint', 'helper', 'pickup'];
