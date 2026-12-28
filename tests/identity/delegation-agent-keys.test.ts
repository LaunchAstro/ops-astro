// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: A delegation never carries a key no agent may hold (#2649): a mint asking decide keeps DELEGATION_EXCLUDES_DECISION (I07); a mint asking share, manage, a money key, a catalogue key no agent holds or a pair that is not key-shaped is refused DELEGATION_WIDENS naming the pair, before a grant is read, and writes nothing; a child mint is refused the same way; a row written before the rule answers DELEGATION_OUT_OF_PURPOSE on such a key at every call; record:write and the task work's keys are unchanged.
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
// writes nothing (`decide` keeps its own refusal, first); a child mint is a mint and is refused the same way; and
// every call asks the rule again, so a row written before it answers nothing
// on such a key. `record:write` and the task work's keys are unchanged.
// Every name and id is made up. The world is `delegation-agent-keys-world.ts`;
// run's forbidden pairs and odd collection names are in
// `delegation-agent-keys-names.test.ts`.

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  mintChildDelegation,
  mintPickupChild,
} from '../../packages/core-records/src/authority/delegations.ts';
import { issueGrant, revokeGrant } from '../../packages/core-records/src/authority/grants.ts';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import { buildKeysWorld, keysHelpers, type KeysWorld } from './delegation-agent-keys-world.ts';
import { insertActor, insertMembership, insertPerson } from './fixture.ts';

const serverUrl = databaseUrlFromEnvironment();

let world: KeysWorld | undefined;
const theWorld = (): KeysWorld => {
  if (world === undefined) throw new Error('the world is built in beforeAll');
  return world;
};

describe.skipIf(serverUrl === undefined)(
  'a delegation never carries a key no agent may hold',
  () => {
    let db: KeysWorld['db'];
    let business: string;
    let ada: string;
    let adaActor: string;
    let bo: string;
    let boActor: string;
    let task: string;
    let agent: string;
    let helper: string;

    beforeAll(async () => {
      world = await buildKeysWorld();
      ({ db, business, ada, adaActor, bo, boActor, task, agent, helper } = world);
    }, 60_000);

    afterAll(async () => {
      await world?.db.drop();
    });

    const { asking, delegationsOf, mint, preRuleRow, ask } = keysHelpers(theWorld);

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
  },
);
