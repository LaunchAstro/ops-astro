// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite conformance: Race attack on #2649 (a fresh agent's, not the builder's): a mint racing its person's revocation, seen in pg_stat_activity; child mints narrowing into a pair no agent may hold, the run ceiling included; a collection spelled with a colon; a pre-rule row used while its parent is revoked; the readers that list a delegation's pairs.
/* eslint-disable max-lines-per-function, max-lines -- one world, the attacks in order */
//
// #2649 race attack: a delegation never carries a key no agent may hold. Each
// attack below states its schedule; a concurrent one is shown in
// pg_stat_activity (a backend waiting on a named holder), never assumed after
// a sleep. Four found defects on the first build (the run ceiling hiding manage and
// share, a collection with a colon) and pass since the fix. Every name and id
// is made up.

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { capabilitiesOf } from '../../packages/core-commands/src/commands/agent-operations.ts';
import { readAccess } from '../../packages/core-commands/src/reads/people.ts';
import { agentMayHold } from '../../packages/core-records/src/authority/agent-credentials.ts';
import {
  checkDelegatedAuthority,
  mintChildDelegation,
  mintDelegation,
  mintPickupChild,
  type Delegation,
  type MintRequest,
} from '../../packages/core-records/src/authority/delegations.ts';
import {
  issueGrant,
  revokeGrant,
  type Action,
} from '../../packages/core-records/src/authority/grants.ts';
import { installTaskSpine } from '../../packages/core-records/src/tasks/install.ts';
import { connect } from '../../packages/core-records/src/tenancy/database.ts';
import {
  createFreshDatabase,
  databaseUrlFromEnvironment,
  type FreshDatabase,
} from '../support/fresh-database.ts';
import { hold, isWaitedOn, waiterOf } from '../support/lock-wait-race.ts';
import {
  insertActor,
  insertAgentActor,
  insertBusiness,
  insertMembership,
  insertPerson,
} from './fixture.ts';

const serverUrl = databaseUrlFromEnvironment();

const ADA_HOLDS: readonly (readonly [string, Action])[] = [
  ['task', 'read'],
  ['task', 'comment'],
  ['task', 'write'],
  ['task', 'manage'],
  ['task', 'share'],
  ['run', 'write'],
  ['run', 'manage'],
  ['run', 'share'],
  ['record', 'write'],
  ['billing', 'read'],
  ['billing', 'write'],
  ['billing', 'manage'],
  // Not catalogue keys: a grant the product's access door would refuse, which
  // only a library caller or the owner can write. For the parsing attack.
  ['task:x', 'manage'],
];

const pairsOf = (d: {
  readonly collections: readonly string[];
  readonly actions: readonly string[];
}): string[] => d.collections.flatMap((c) => d.actions.map((a) => `${c}:${a}`));

/** A fresh purpose word, in the shape `delegations_purpose_shape` allows. */
const purpose = (prefix: string): string => `${prefix}_${randomUUID().slice(0, 8)}`;

describe.skipIf(serverUrl === undefined)('attack: a delegation key no agent may hold', () => {
  let db: FreshDatabase;
  let business: string;
  let ada: string;
  let adaActor: string;
  let cy: string;
  let cyActor: string;
  let cyTaskRead: string;
  let task: string;

  const grant = async (person: string, actor: string, collection: string, action: Action) =>
    await db.app.withBusiness(business, async (tx) => {
      const issued = await issueGrant(tx, [{ kind: 'person', id: person }], {
        subject: { kind: 'person', id: person },
        scope: { kind: 'business', id: null },
        collection,
        action,
        parentGrantId: null,
        grantedByActorId: actor,
      });
      if (!issued.ok) throw new Error(`fixture: ${collection}:${action} ${issued.refusal.code}`);
      return issued.value;
    });

  beforeAll(async () => {
    db = await createFreshDatabase({ part: 'l2' });
    business = await insertBusiness(db.app, 'alpha');
    await db.app.withBusiness(business, async (tx) => {
      ada = await insertPerson(tx, 'Ada');
      adaActor = await insertActor(tx, ada);
      await insertMembership(tx, ada);
      cy = await insertPerson(tx, 'Cy');
      cyActor = await insertActor(tx, cy);
      await insertMembership(tx, cy);
      const spine = await installTaskSpine(tx);
      task = randomUUID();
      await tx.query(
        'insert into records (business_id, id, record_type_id, data) values ($1, $2, $3, $4)',
        [business, task, spine.taskTypeId, { title: 'made-up work' }],
      );
    });
    for (const [collection, action] of ADA_HOLDS) {
      // oxlint-disable-next-line no-await-in-loop -- one at a time
      await grant(ada, adaActor, collection, action);
    }
    cyTaskRead = await grant(cy, cyActor, 'task', 'read');
  }, 60_000);

  afterAll(async () => {
    await db?.drop();
  });

  const newAgent = async (): Promise<string> =>
    await db.app.withBusiness(business, async (tx) => await insertAgentActor(tx));

  const asking = (
    agent: string,
    collections: readonly string[],
    actions: readonly Action[],
    by?: { readonly person: string; readonly actor: string },
    word: string = purpose('p'),
  ): MintRequest => ({
    agentActorId: agent,
    delegatePersonId: by?.person ?? ada,
    mintedByActorId: by?.actor ?? adaActor,
    purpose: word,
    collections,
    actions,
    purposeScope: { kind: 'record', id: task },
    expiresAt: new Date(Date.now() + 3_600_000),
  });

  const mint = async (request: MintRequest) =>
    await db.app.withBusiness(business, async (tx) => await mintDelegation(tx, request));

  const rowsOf = async (agent: string) =>
    await db.admin.execute<{
      readonly id: string;
      readonly collections: string[];
      readonly actions: string[];
    }>('select id, collections, actions from public.delegations where agent_actor_id = $1', [
      agent,
    ]);

  /** A row written before #2649, by the owner, beside a real minted one (see the builder's proof). */
  const preRuleRow = async (
    collections: readonly string[],
    actions: readonly Action[],
    of: { readonly agentId?: string; readonly parentId?: string | null } = {},
  ): Promise<Delegation> => {
    const agentId = of.agentId ?? (await newAgent());
    const template = await mint(asking(await newAgent(), ['task'], ['read']));
    if (!template.ok) throw new Error(`fixture: ${template.refusal.code}`);
    const id = randomUUID();
    const word = purpose('old');
    await db.admin.execute(
      `insert into public.delegations
       (business_id, id, agent_actor_id, delegate_person_id, minted_by_actor_id, purpose,
        collections, actions, purpose_scope_kind, purpose_scope_id, credential_hash, expires_at,
        credential_scheme, credential_key_id, parent_delegation_id)
     select business_id, $2, $3, delegate_person_id, minted_by_actor_id, $4, $5, $6,
            purpose_scope_kind, purpose_scope_id, md5(random()::text) || md5(random()::text),
            expires_at, credential_scheme, credential_key_id, $7
       from public.delegations where id = $1`,
      [template.value.delegation.id, id, agentId, word, collections, actions, of.parentId ?? null],
    );
    return {
      ...template.value.delegation,
      id,
      agentActorId: agentId,
      purpose: word,
      collections,
      actions: actions as Delegation['actions'],
      parentDelegationId: of.parentId ?? null,
    };
  };

  const ask = async (delegation: Delegation, collection: string, action: Action) =>
    await db.app.withBusiness(
      business,
      async (tx) =>
        await checkDelegatedAuthority(tx, delegation, {
          collection,
          action,
          scope: { kind: 'record', id: task },
        }),
    );

  describe('attack 1: a mint racing its person losing the key', () => {
    it('a mint that read the grant, then waited on a delegation row while the grant was revoked, lands; it reaches nothing', async () => {
      const agent = await newAgent();
      const word = purpose('race');
      // The slot's first holder: a live delegation for this agent and purpose.
      const first = await mint(
        asking(agent, ['task'], ['read'], { person: cy, actor: cyActor }, word),
      );
      if (!first.ok) throw new Error(`fixture: ${first.refusal.code}`);
      const firstId = first.value.delegation.id;

      // Holder: locks that row, and at its end hands it back (settles) and commits.
      const held = await hold(
        db,
        async (execute) => {
          await execute('select 1 from public.delegations where id = $1 for update', [firstId]);
        },
        async (execute) => {
          await execute('update public.delegations set settled_at = now() where id = $1', [
            firstId,
          ]);
        },
      );
      try {
        // Racer: the mint reads Cy's task:read (held), then blocks at its `for update`.
        const pending = mint(
          asking(agent, ['task'], ['read'], { person: cy, actor: cyActor }, word),
        );
        const began = await waiterOf(db, held);
        expect(began).toBeTruthy();
        // While it waits on the named holder, Cy loses the key, committed.
        // On a connection of its own: the app pool is one connection, held by the waiting mint.
        const revoker = connect(db.appUrl);
        try {
          const revoked = await revoker.withBusiness(
            business,
            async (tx) => await revokeGrant(tx, cyTaskRead),
          );
          expect(revoked).not.toBeNull();
        } finally {
          await revoker.close();
        }
        expect(await isWaitedOn(db, held)).toBe(true);
        await held.letGo();
        const minted = await pending;

        // What lands: the delegation is written for a key its person no longer
        // holds (pre-existing: the mint's grant read takes no lock) ...
        expect(minted.ok).toBe(true);
        if (!minted.ok) return;
        // ... and it reaches nothing on it: every call asks the person again.
        const answer = await ask(minted.value.delegation, 'task', 'read');
        expect(answer.ok || answer.refusal.code).toBe('DELEGATION_NARROWED');
        // And no pair of it is one no agent may hold.
        expect(pairsOf(minted.value.delegation).filter((k) => !agentMayHold(k))).toEqual([]);
      } finally {
        await held.letGo();
      }
    }, 30_000);

    it('a mint asking a key no agent may hold is refused while the slot row is held, without ever waiting', async () => {
      const agent = await newAgent();
      const word = purpose('race');
      const first = await mint(asking(agent, ['task'], ['read'], undefined, word));
      if (!first.ok) throw new Error(`fixture: ${first.refusal.code}`);
      const held = await hold(db, async (execute) => {
        await execute('select 1 from public.delegations where id = $1 for update', [
          first.value.delegation.id,
        ]);
      });
      try {
        const minted = await mint(asking(agent, ['billing'], ['manage'], undefined, word));
        expect(minted.ok || minted.refusal.code).toBe('DELEGATION_WIDENS');
        // It answered while the holder still holds: nobody waited on it.
        expect(await isWaitedOn(db, held)).toBe(false);
      } finally {
        await held.letGo();
      }
      expect((await rowsOf(agent)).length).toBe(1);
    });
  });

  describe('attack 2: a child mint widening', () => {
    // DEFECT: keyNoAgentHolds skips any pair outside the `run` ceiling, so
    // run:manage and run:share are never asked of agentMayHold. The row then
    // stores `manage`/`share`, and every reader that lists its pairs raw
    // (child-work.ts childFacts' permittedOperations, run-scopes, signal,
    // agent-scope) shows the agent holding them.
    it.each([
      ['run:manage', ['write', 'manage']],
      ['run:share', ['write', 'share']],
    ] as const)('a fresh mint of run carrying %s is refused', async (_key, actions) => {
      const agent = await newAgent();
      const minted = await mint(asking(agent, ['run'], actions));
      expect(minted.ok || minted.refusal.code).toBe('DELEGATION_WIDENS');
      expect(await rowsOf(agent)).toEqual([]);
    });

    it('a child of a pre-rule parent narrowed to run, with manage, is refused (a strict subset, and the ceiling hides the pair)', async () => {
      const parent = await preRuleRow(['task', 'run'], ['read', 'write', 'manage']);
      const helper = await newAgent();
      const child = await db.app.withBusiness(
        business,
        async (tx) =>
          await mintChildDelegation(tx, parent, {
            agentActorId: helper,
            purpose: purpose('child'),
            collections: ['run'],
            actions: ['write', 'manage'],
            expiresAt: new Date(Date.now() + 1_800_000),
          }),
      );
      const rows = await rowsOf(helper);
      // What landed, for the report: a child row naming run:manage.
      const landed = rows.flatMap((r) => pairsOf(r).filter((k) => !agentMayHold(k)));
      expect({ code: child.ok || child.refusal.code, landed }).toEqual({
        code: 'DELEGATION_WIDENS',
        landed: [],
      });
    });

    it('a child of a pre-rule parent carrying billing: its narrower task child stands and reaches no billing; a billing child is refused', async () => {
      const parent = await preRuleRow(['task', 'run', 'billing'], ['read', 'write']);
      const helper = await newAgent();
      const childOf = async (collections: readonly string[], actions: readonly Action[]) =>
        await db.app.withBusiness(
          business,
          async (tx) =>
            await mintChildDelegation(tx, parent, {
              agentActorId: helper,
              purpose: purpose('child'),
              collections,
              actions,
              expiresAt: new Date(Date.now() + 1_800_000),
            }),
        );
      const mixed = await childOf(['task', 'billing'], ['read']);
      expect(mixed.ok || mixed.refusal.code).toBe('DELEGATION_WIDENS');
      const fine = await childOf(['task'], ['read', 'write']);
      expect(fine.ok).toBe(true);
      if (!fine.ok) return;
      const billing = await ask(fine.value.delegation, 'billing', 'read');
      expect(billing.ok || billing.refusal.code).toBe('DELEGATION_OUT_OF_PURPOSE');
      expect((await ask(fine.value.delegation, 'task', 'write')).ok).toBe(true);
    });

    it("a pickup child under a pre-rule parent carrying billing keeps billing (the parent's) and is refused", async () => {
      const parent = await preRuleRow(['task', 'run', 'billing'], ['read', 'comment', 'write']);
      const agent = await newAgent();
      const child = await db.app.withBusiness(
        business,
        async (tx) =>
          await mintPickupChild(tx, parent.id, {
            agentActorId: agent,
            purpose: purpose('pick'),
            collections: ['task', 'billing'],
            actions: ['read', 'write'],
            expiresAt: new Date(Date.now() + 1_800_000),
            delegatePersonId: parent.delegatePersonId,
            mintedByActorId: parent.mintedByActorId,
            taskId: task,
          }),
      );
      expect(child.ok || child.refusal.code).toBe('DELEGATION_WIDENS');
      expect(await rowsOf(agent)).toEqual([]);
    });

    // DEFECT (low: needs a grant on a collection the catalogue does not have,
    // which only a library caller or the owner can write): agentMayHold parses
    // `collection:action` by splitting on ':', so a collection with a colon
    // hides the action. `task:x` x `manage` is read as `task:x`, and the mint
    // stores a delegation carrying manage, which a call then answers.
    it('a collection with a colon does not hide manage from the rule', async () => {
      const agent = await newAgent();
      const minted = await mint(asking(agent, ['task:x'], ['manage']));
      const reach = minted.ok ? await ask(minted.value.delegation, 'task:x', 'manage') : undefined;
      expect({
        mint: minted.ok || minted.refusal.code,
        call: reach === undefined ? 'none' : reach.ok || reach.refusal.code,
      }).toEqual({ mint: 'DELEGATION_WIDENS', call: 'none' });
    });

    it('odd casing names no money key: BILLING is not billing, and no grant or call joins them', async () => {
      const agent = await newAgent();
      // Ada holds no grant named BILLING, so the mint is refused at the grant check.
      const minted = await mint(asking(agent, ['BILLING'], ['read']));
      expect(minted.ok || minted.refusal.code).toBe('DELEGATION_WIDENS');
      // A pre-rule row naming BILLING reaches nothing on billing.
      const old = await preRuleRow(['task', 'BILLING'], ['read']);
      const answer = await ask(old, 'billing', 'read');
      expect(answer.ok || answer.refusal.code).toBe('DELEGATION_OUT_OF_PURPOSE');
    });
  });

  describe('attack 3: an old row used mid-change, and the readers of its pairs', () => {
    it("a pre-rule child's money key is refused at once while its parent's revocation is in flight, and after it commits", async () => {
      const parent = await preRuleRow(['task', 'run', 'billing'], ['read', 'write', 'manage']);
      const child = await preRuleRow(['billing'], ['manage'], { parentId: parent.id });
      // Holder: revokes the parent, uncommitted, holding its row.
      const held = await hold(db, async (execute) => {
        await execute(
          `update public.delegations set revoked_at = greatest(now(), granted_at),
                  revocation_cause = 'delegation_revoked' where id = $1`,
          [parent.id],
        );
      });
      try {
        const during = await ask(child, 'billing', 'manage');
        expect(during.ok || during.refusal.code).toBe('DELEGATION_OUT_OF_PURPOSE');
        expect(await isWaitedOn(db, held)).toBe(false);
      } finally {
        await held.letGo();
      }
      // After the revocation commits the static refusal still comes first
      // (before the parent's DELEGATION_REVOKED): it names no state of the
      // parent or the person.
      const after = await ask(child, 'billing', 'manage');
      expect(after.ok || after.refusal.code).toBe('DELEGATION_OUT_OF_PURPOSE');
    });

    it('session.capabilities (capabilitiesOf) lists no pair of a pre-rule row that no agent may hold', async () => {
      const old = await preRuleRow(
        ['task', 'run', 'billing'],
        ['read', 'write', 'manage', 'share'],
      );
      const caps = await db.app.withBusiness(
        business,
        async (tx) => await capabilitiesOf(tx, { actorId: old.agentActorId } as never, old),
      );
      const listed = caps.grants.map((g) => `${g.collection}:${g.action}`).toSorted();
      expect(listed.filter((k) => !agentMayHold(k))).toEqual([]);
      expect(listed).toEqual(['run:write', 'task:read', 'task:write']);
    });

    it('Settings Access (readAccess) lists no pair of a pre-rule row that no agent may hold', async () => {
      const old = await preRuleRow(['task', 'billing'], ['read', 'write', 'manage']);
      const access = await db.app.withBusiness(business, async (tx) => await readAccess(tx));
      const agent = access.agents.find((a) => a.delegationId === old.id);
      expect(agent).toBeDefined();
      const listed = (agent?.permissions ?? []).map((p) => `${p.collection}:${p.action}`);
      expect(listed.filter((k) => !agentMayHold(k))).toEqual([]);
      expect(listed.toSorted()).toEqual(['task:read', 'task:write']);
    });

    it('a pre-rule row whose first collection is a money one loses the purpose read (`purpose` authority asks collections[0]:read)', async () => {
      // Not a widening: a fail-closed change for a row that carries billing first.
      const old = await preRuleRow(['billing', 'task'], ['read', 'write']);
      const purposeQuestion = await ask(old, old.collections[0] ?? 'task', 'read');
      expect(purposeQuestion.ok || purposeQuestion.refusal.code).toBe('DELEGATION_OUT_OF_PURPOSE');
      expect((await ask(old, 'task', 'read')).ok).toBe(true);
    });
  });
});
