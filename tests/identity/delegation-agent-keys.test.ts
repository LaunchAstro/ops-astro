// SPDX-License-Identifier: AGPL-3.0-only
/* eslint-disable max-lines-per-function -- one world, its proofs in order */
//
// #2649: a delegation never carries a key no agent may hold. `agentMayHold`
// (agent-credentials.ts) is the rule an agent credential already keeps (API-2,
// #2419): never `decide`, `share` or `manage`, never a money key (`billing`,
// and the money set in step-up.ts), never a catalogue key no agent holds. A
// delegation is its collections times its actions, and before this it asked
// only whether the delegating person held each pair, so a person holding
// `billing:manage` could mint it for an agent. Only the command door's
// `agent: 'never'` kept the agent out.
//
// Now the mint refuses any pair the rule refuses, before a grant is read, and
// writes nothing; a child mint is a mint and is refused the same way; and
// every call asks the rule again, so a row written before it answers nothing
// on such a key. `record:write` and the task work's keys are unchanged.
// Every name and id is made up.

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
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
import {
  createFreshDatabase,
  databaseUrlFromEnvironment,
  type FreshDatabase,
} from '../support/fresh-database.ts';
import {
  insertActor,
  insertAgentActor,
  insertBusiness,
  insertMembership,
  insertPerson,
} from './fixture.ts';

const serverUrl = databaseUrlFromEnvironment();

/** What Ada holds over the whole business: every key the proofs below mint or ask. */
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

describe.skipIf(serverUrl === undefined)(
  'a delegation never carries a key no agent may hold',
  () => {
    let db: FreshDatabase;
    let business: string;
    let ada: string;
    let adaActor: string;
    let bo: string;
    let boActor: string;
    let task: string;
    let agent: string;
    let helper: string;

    beforeAll(async () => {
      db = await createFreshDatabase({ part: 'l2' });
      business = await insertBusiness(db.app, 'alpha');
      await db.app.withBusiness(business, async (tx) => {
        ada = await insertPerson(tx, 'Ada');
        adaActor = await insertActor(tx, ada);
        await insertMembership(tx, ada);
        bo = await insertPerson(tx, 'Bo');
        boActor = await insertActor(tx, bo);
        await insertMembership(tx, bo);
        agent = await insertAgentActor(tx);
        helper = await insertAgentActor(tx);
        for (const [collection, action] of ADA_HOLDS) {
          // oxlint-disable-next-line no-await-in-loop -- one transaction, one connection
          const issued = await issueGrant(tx, [{ kind: 'person', id: ada }], {
            subject: { kind: 'person', id: ada },
            scope: { kind: 'business', id: null },
            collection,
            action,
            parentGrantId: null,
            grantedByActorId: adaActor,
          });
          if (!issued.ok)
            throw new Error(`fixture: ${collection}:${action} ${issued.refusal.code}`);
        }
        const spine = await installTaskSpine(tx);
        task = randomUUID();
        await tx.query(
          'insert into records (business_id, id, record_type_id, data) values ($1, $2, $3, $4)',
          [business, task, spine.taskTypeId, { title: 'made-up work' }],
        );
      });
    }, 60_000);

    afterAll(async () => {
      await db?.drop();
    });

    const asking = (
      collections: readonly string[],
      actions: readonly Action[],
      by: { readonly person: string; readonly actor: string } = { person: ada, actor: adaActor },
    ): MintRequest => ({
      agentActorId: agent,
      delegatePersonId: by.person,
      mintedByActorId: by.actor,
      purpose: `p_${randomUUID().slice(0, 8)}`,
      collections,
      actions,
      purposeScope: { kind: 'record', id: task },
      expiresAt: new Date(Date.now() + 3_600_000),
    });

    const delegationsOf = async (actorId: string): Promise<number> => {
      const [row] = await db.admin.execute<{ readonly n: number }>(
        'select count(*)::int as n from public.delegations where agent_actor_id = $1',
        [actorId],
      );
      return row?.n ?? 0;
    };

    const mint = async (request: MintRequest) =>
      await db.app.withBusiness(business, async (tx) => await mintDelegation(tx, request));

    /**
     * A row written before #2649: a delegation's operation set is fixed at mint
     * (a trigger), so the owner inserts it beside a real minted one, copying its
     * key columns, with the wider set and a credential nobody holds.
     */
    const preRuleRow = async (
      collections: readonly string[],
      actions: readonly Action[],
      of: { readonly agentId: string; readonly parentId: string | null } = {
        agentId: agent,
        parentId: null,
      },
    ): Promise<Delegation> => {
      const template = await mint(asking(['task'], ['read']));
      if (!template.ok) throw new Error(`fixture: ${template.refusal.code}`);
      const id = randomUUID();
      const purpose = `old_${randomUUID().slice(0, 8)}`;
      await db.admin.execute(
        `insert into public.delegations
         (business_id, id, agent_actor_id, delegate_person_id, minted_by_actor_id, purpose,
          collections, actions, purpose_scope_kind, purpose_scope_id, credential_hash, expires_at,
          credential_scheme, credential_key_id, parent_delegation_id)
       select business_id, $2, $3, delegate_person_id, minted_by_actor_id, $4, $5, $6,
              purpose_scope_kind, purpose_scope_id, md5(random()::text) || md5(random()::text),
              expires_at, credential_scheme, credential_key_id, $7
         from public.delegations where id = $1`,
        [template.value.delegation.id, id, of.agentId, purpose, collections, actions, of.parentId],
      );
      return {
        ...template.value.delegation,
        id,
        agentActorId: of.agentId,
        purpose,
        collections,
        actions: actions as Delegation['actions'],
        parentDelegationId: of.parentId,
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

    describe('at the mint', () => {
      it('refuses a money key its person holds, billing:manage, and writes nothing', async () => {
        const before = await delegationsOf(agent);
        const minted = await mint(asking(['billing'], ['manage']));
        expect(minted.ok).toBe(false);
        if (minted.ok) return;
        expect(minted.refusal.code).toBe('DELEGATION_WIDENS');
        expect(minted.refusal.fixes.join(' ')).toContain('billing:manage');
        expect(await delegationsOf(agent)).toBe(before);
      });

      it('refuses a purpose whose collections times actions reaches one: task and billing, read', async () => {
        const before = await delegationsOf(agent);
        const minted = await mint(asking(['task', 'billing'], ['read']));
        expect(minted.ok || minted.refusal.code).toBe('DELEGATION_WIDENS');
        expect(await delegationsOf(agent)).toBe(before);
      });

      it.each([
        ['manage on a record', ['record'], ['manage']],
        ['share on a task', ['task'], ['share']],
        ['a catalogue key no agent holds, chat:comment', ['chat'], ['comment']],
      ] as const)('refuses %s, though its person holds it', async (_why, collections, actions) => {
        const before = await delegationsOf(agent);
        const minted = await mint(asking(collections, actions));
        expect(minted.ok || minted.refusal.code).toBe('DELEGATION_WIDENS');
        expect(await delegationsOf(agent)).toBe(before);
      });

      it('refuses before reading a grant: a person holding no billing key is told the same', async () => {
        const minted = await mint(asking(['billing'], ['manage'], { person: bo, actor: boActor }));
        const asAda = await mint(asking(['billing'], ['manage']));
        expect(minted.ok || minted.refusal).toEqual(asAda.ok || asAda.refusal);
      });

      it('mints record:write and the task work keys as before, and answers them at a call', async () => {
        const record = await mint(asking(['record'], ['write']));
        const work = await mint(asking(['task', 'run'], ['read', 'comment', 'write']));
        expect(record.ok && work.ok).toBe(true);
        if (!record.ok || !work.ok) return;
        expect((await ask(record.value.delegation, 'record', 'write')).ok).toBe(true);
        expect((await ask(work.value.delegation, 'task', 'write')).ok).toBe(true);
        expect((await ask(work.value.delegation, 'run', 'write')).ok).toBe(true);
      });
    });

    describe('at each call', () => {
      it("refuses a pre-rule row's money and manage keys, and still answers its other keys", async () => {
        const old = await preRuleRow(['task', 'billing'], ['read', 'write', 'manage']);
        for (const [collection, action] of [
          ['billing', 'manage'],
          ['billing', 'read'],
          ['task', 'manage'],
        ] as const) {
          // oxlint-disable-next-line no-await-in-loop -- one question at a time
          const answer = await ask(old, collection, action);
          expect(answer.ok || answer.refusal.code, `${collection}:${action}`).toBe(
            'DELEGATION_OUT_OF_PURPOSE',
          );
        }
        expect((await ask(old, 'task', 'write')).ok).toBe(true);
        // The decision keeps its own ground.
        const decide = await ask(old, 'task', 'decide');
        expect(decide.ok || decide.refusal.code).toBe('DELEGATION_EXCLUDES_DECISION');
      });

      it('refuses a pre-rule child its money key at its call', async () => {
        const parent = await preRuleRow(['task', 'run', 'billing'], ['read', 'write', 'manage']);
        const child = await preRuleRow(['billing'], ['manage'], {
          agentId: helper,
          parentId: parent.id,
        });
        const answer = await ask(child, 'billing', 'manage');
        expect(answer.ok || answer.refusal.code).toBe('DELEGATION_OUT_OF_PURPOSE');
      });
    });

    describe('a child mint is a mint', () => {
      it('refuses a child asking a money key its pre-rule parent carries, and writes no child', async () => {
        const parent = await preRuleRow(['task', 'run', 'billing'], ['read', 'write', 'manage']);
        const before = await delegationsOf(helper);
        const child = await db.app.withBusiness(
          business,
          async (tx) =>
            await mintChildDelegation(tx, parent, {
              agentActorId: helper,
              purpose: `child_${randomUUID().slice(0, 8)}`,
              collections: ['billing'],
              actions: ['manage'],
              expiresAt: new Date(Date.now() + 1_800_000),
            }),
        );
        expect(child.ok || child.refusal.code).toBe('DELEGATION_WIDENS');
        expect(await delegationsOf(helper)).toBe(before);
      });

      // Sol round 1, S2655-2: a pickup child dropped asked collections its
      // launch does not carry before the rule saw them, so a request naming
      // billing, or a collection spelled task:x, wrote a narrower child.
      it.each([
        ['billing', ['task', 'billing']],
        ['a collection with a colon', ['task', 'task:x']],
      ] as const)(
        'refuses a pickup child asking %s, though the launch does not carry it, and writes no child',
        async (_why, collections) => {
          const launch = await mint(asking(['task', 'run'], ['read', 'comment', 'write']));
          if (!launch.ok) throw new Error(`fixture: ${launch.refusal.code}`);
          const before = await delegationsOf(helper);
          const child = await db.app.withBusiness(
            business,
            async (tx) =>
              await mintPickupChild(tx, launch.value.delegation.id, {
                agentActorId: helper,
                purpose: `pick_${randomUUID().slice(0, 8)}`,
                collections,
                actions: ['read', 'write'],
                expiresAt: new Date(Date.now() + 1_800_000),
                delegatePersonId: ada,
                mintedByActorId: adaActor,
                taskId: task,
              }),
          );
          expect(child.ok || child.refusal.code).toBe('DELEGATION_WIDENS');
          expect(await delegationsOf(helper)).toBe(before);
        },
      );

      // I07 holds on every mint: a pickup child asking decide, beside a key no
      // agent holds, is refused on the decision's own ground, first.
      it('refuses a pickup child asking decide with DELEGATION_EXCLUDES_DECISION, not as a key', async () => {
        const launch = await mint(asking(['task', 'run'], ['read', 'comment', 'write']));
        if (!launch.ok) throw new Error(`fixture: ${launch.refusal.code}`);
        const before = await delegationsOf(helper);
        const child = await db.app.withBusiness(
          business,
          async (tx) =>
            await mintPickupChild(tx, launch.value.delegation.id, {
              agentActorId: helper,
              purpose: `pick_${randomUUID().slice(0, 8)}`,
              collections: ['task', 'billing'],
              actions: ['read', 'decide'],
              expiresAt: new Date(Date.now() + 1_800_000),
              delegatePersonId: ada,
              mintedByActorId: adaActor,
              taskId: task,
            }),
        );
        expect(child.ok || child.refusal.code).toBe('DELEGATION_EXCLUDES_DECISION');
        expect(await delegationsOf(helper)).toBe(before);
      });

      // Sol round 1, S2655-3: a helper child's refusal waited on its
      // parent's run authority, a grant read, so a person who lost run:write
      // was told DELEGATION_NARROWED instead.
      it("refuses a helper child asking billing:manage before its parent's authority is read", async () => {
        const cy = await db.app.withBusiness(business, async (tx) => {
          const person = await insertPerson(tx, 'Cy');
          const actor = await insertActor(tx, person);
          await insertMembership(tx, person);
          const grants: Record<string, string> = {};
          for (const [collection, action] of [
            ['task', 'read'],
            ['task', 'comment'],
            ['task', 'write'],
            ['run', 'write'],
          ] as const) {
            // oxlint-disable-next-line no-await-in-loop -- one transaction, one connection
            const issued = await issueGrant(tx, [{ kind: 'person', id: person }], {
              subject: { kind: 'person', id: person },
              scope: { kind: 'business', id: null },
              collection,
              action,
              parentGrantId: null,
              grantedByActorId: actor,
            });
            if (!issued.ok) throw new Error(`fixture: ${issued.refusal.code}`);
            grants[`${collection}:${action}`] = issued.value;
          }
          return { person, actor, runWrite: grants['run:write'] ?? '' };
        });
        const parent = await mint(
          asking(['task', 'run'], ['read', 'comment', 'write'], {
            person: cy.person,
            actor: cy.actor,
          }),
        );
        if (!parent.ok) throw new Error(`fixture: ${parent.refusal.code}`);
        await db.app.withBusiness(business, async (tx) => {
          await revokeGrant(tx, cy.runWrite);
        });
        const before = await delegationsOf(helper);
        const child = await db.app.withBusiness(
          business,
          async (tx) =>
            await mintChildDelegation(tx, parent.value.delegation, {
              agentActorId: helper,
              purpose: `child_${randomUUID().slice(0, 8)}`,
              collections: ['billing'],
              actions: ['manage'],
              expiresAt: new Date(Date.now() + 1_800_000),
            }),
        );
        expect(child.ok || child.refusal.code).toBe('DELEGATION_WIDENS');
        expect(await delegationsOf(helper)).toBe(before);
      });
    });

    /** A live launch, for the child mints below. */
    const launched = async (): Promise<Delegation> => {
      const launch = await mint(asking(['task', 'run'], ['read', 'comment', 'write']));
      if (!launch.ok) throw new Error(`fixture: ${launch.refusal.code}`);
      return launch.value.delegation;
    };

    /** The three ways a delegation is minted, each asked the same request. */
    const MINTS = {
      mint: async (collections: readonly string[], actions: readonly Action[]) =>
        await mint(asking(collections, actions)),
      helper: async (collections: readonly string[], actions: readonly Action[]) => {
        const parent = await launched();
        return await db.app.withBusiness(
          business,
          async (tx) =>
            await mintChildDelegation(tx, parent, {
              agentActorId: helper,
              purpose: `child_${randomUUID().slice(0, 8)}`,
              collections,
              actions,
              expiresAt: new Date(Date.now() + 1_800_000),
            }),
        );
      },
      pickup: async (collections: readonly string[], actions: readonly Action[]) => {
        const parent = await launched();
        return await db.app.withBusiness(
          business,
          async (tx) =>
            await mintPickupChild(tx, parent.id, {
              agentActorId: helper,
              purpose: `pick_${randomUUID().slice(0, 8)}`,
              collections,
              actions,
              expiresAt: new Date(Date.now() + 1_800_000),
              delegatePersonId: ada,
              mintedByActorId: adaActor,
              taskId: task,
            }),
        );
      },
    } as const;

    const EVERY_MINT = Object.keys(MINTS) as readonly (keyof typeof MINTS)[];

    describe('run asked for a key no agent holds', () => {
      // Sol round 2, S2655-4: run asked for manage or share alone was told
      // only the ceiling's words, never which pair no agent holds.
      it.each(EVERY_MINT.flatMap((how) => (['manage', 'share'] as const).map((a) => [how, a])))(
        'the %s refuses run:%s once, naming the pair and the ceiling, and writes nothing',
        async (how, action) => {
          const before = (await delegationsOf(agent)) + (await delegationsOf(helper));
          const minted = await MINTS[how as keyof typeof MINTS](['run'], [action as Action]);
          expect(minted.ok || minted.refusal.code).toBe('DELEGATION_WIDENS');
          if (minted.ok) return;
          const words = minted.refusal.fixes.join(' ');
          expect(words).toContain(`no agent holds run:${action}`);
          expect(words).toContain('run carries write only');
          // The launch each child mint stands on is the only new row.
          const after = (await delegationsOf(agent)) + (await delegationsOf(helper));
          expect(after - before).toBe(how === 'mint' ? 0 : 1);
        },
      );
    });

    describe("a collection named for an object's own property", () => {
      // Sol round 2, S2655-5: the run ceiling was read before the key's
      // shape, and without an own-property check, so these names threw a
      // TypeError where a refusal belongs.
      it.each(
        EVERY_MINT.flatMap((how) => (['__proto__', 'toString'] as const).map((c) => [how, c])),
      )('the %s refuses %s as a key no agent holds, not a TypeError', async (how, collection) => {
        const minted = await MINTS[how as keyof typeof MINTS]([collection], ['read']);
        expect(minted.ok || minted.refusal.code).toBe('DELEGATION_WIDENS');
        if (minted.ok) return;
        expect(minted.refusal.fixes.join(' ')).toContain(`no agent holds ${collection}:read`);
      });

      it.each(EVERY_MINT)(
        'the %s refuses constructor, a key-shaped name, as a refusal, not a TypeError',
        async (how) => {
          const minted = await MINTS[how](['constructor'], ['read']);
          expect(minted.ok).toBe(false);
        },
      );

      // With the shape check passed, a pickup keeps only the collections its
      // launch carries; asking none of them left nothing to write, and the
      // insert threw on the table's own check.
      it('a pickup asking only collections its launch does not carry is refused, and writes no child', async () => {
        const before = await delegationsOf(helper);
        const child = await MINTS.pickup(['record'], ['read']);
        expect(child.ok || child.refusal.code).toBe('DELEGATION_WIDENS');
        expect(await delegationsOf(helper)).toBe(before);
      });

      it('a pre-rule row carrying constructor answers a refusal at its call, not a TypeError', async () => {
        const old = await preRuleRow(['task', 'constructor'], ['read']);
        const answer = await ask(old, 'constructor', 'read');
        expect(answer.ok).toBe(false);
        expect((await ask(old, 'task', 'read')).ok).toBe(true);
      });
    });
  },
);
