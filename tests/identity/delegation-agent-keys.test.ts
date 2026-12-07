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
  type Delegation,
  type MintRequest,
} from '../../packages/core-records/src/authority/delegations.ts';
import { issueGrant, type Action } from '../../packages/core-records/src/authority/grants.ts';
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
  '#2649 a delegation never carries a key no agent may hold',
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
    });
  },
);
