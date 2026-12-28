// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: access ended or a short grant issued while a task check runs is seen before the live token is signed: the mint is refused, or capped at the grant's expiry
//
// #1277 PR 2: a mint asks every check in one transaction, and reads the
// grants' expiry and the login's standing after the last of them. The task
// check is the injected `admit`, which runs the real `admitRead` and changes
// something on another connection, before or after it:
// - access ended while it runs refuses the whole mint, board included;
// - a short grant issued while it runs caps the token;
// - a grant that admitted the task and expired while the mint ran leaves no
//   token (red at 2e6c882: a fresh 300 s token);
// - a login remapped to another person while it runs refuses the mint, so no
//   token's `sub` lists another person's topic (red at 2e6c882).

import { setTimeout as sleep } from 'node:timers/promises';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { liveRealtimeSettings } from '../../apps/api/live-realtime-settings.ts';
import { mintLiveToken, type LiveRealtimeOptions } from '../../apps/api/live-realtime.ts';
import { admitRead } from '../../packages/core-commands/src/reads/dispatch.ts';
import { enrol, grantTo, type Member } from '../commands/fixture.ts';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import { createTokenWorld, opened, type TokenWorld } from './live-token-world.ts';

let world: TokenWorld;

/** The live options whose task check runs `before`, the real check, then `after`. */
function liveWith(
  before: () => Promise<void>,
  after: () => Promise<void> = async () => {},
): LiveRealtimeOptions {
  const { minting } = liveRealtimeSettings(world.settings());
  if (minting === undefined) throw new Error('the world sets the signing key');
  return {
    minting,
    admit: async (tx, session, request) => {
      await before();
      const answer = await admitRead(tx, session, request);
      await after();
      return answer;
    },
  };
}

const admin = async (sql: string, params: readonly unknown[]) =>
  await world.fixture.db.admin.execute(sql, params);

async function readerOfAll(name: string): Promise<Member> {
  const member = await enrol(world.fixture.db.app, world.alpha, name);
  await world.fixture.db.app.withBusiness(world.alpha, async (tx) => {
    await grantTo(tx, member, 'read');
  });
  return member;
}

const mintFor = async (live: LiveRealtimeOptions, member: Member, topics: readonly string[]) =>
  await mintLiveToken(world.fixture.db.app, live, world.alpha, member.presented, { topics });

// eslint-disable-next-line max-lines-per-function -- one suite over one world
describe.skipIf(databaseUrlFromEnvironment() === undefined)(
  'a Realtime token reads access and expiry after its last admission',
  { timeout: 120_000 },
  // eslint-disable-next-line max-lines-per-function -- one suite over one world
  () => {
    beforeAll(async () => {
      world = await createTokenWorld('live_token_order');
    }, 240_000);

    afterAll(async () => {
      await world?.drop();
    });

    it("access ended while a task's check runs refuses the whole mint as an ended access is refused", async () => {
      const ada = await readerOfAll('ada');
      const live = liveWith(async () => {
        await admin(
          `update public.memberships set active = false, ended_at = now()
            where business_id = $1 and person_id = $2`,
          [world.alpha, ada.personId],
        );
        await admin(
          `insert into public.access_endings (business_id, person_id, login_id, ended_by_actor_id)
           select business_id, person_id, login_id, $3 from public.person_logins
            where business_id = $1 and person_id = $2`,
          [world.alpha, ada.personId, world.member.actorId],
        );
      });
      const minted = await mintFor(live, ada, ['board', `task:${world.tasks[0]}`]);
      expect(minted).not.toHaveProperty('token');
      // Refused as a mint after the ending is refused: the sign-in's own refusal.
      const after = await mintFor(
        liveWith(async () => {}),
        ada,
        ['board'],
      );
      expect(minted).toStrictEqual(after);
    });

    it("a 10-second grant issued while a task's check runs caps the token at its expiry", async () => {
      const ben = await readerOfAll('ben');
      // Written on the admin connection: the mint's transaction holds the app's.
      const live = liveWith(async () => {
        await admin(
          `insert into public.grants (business_id, id, subject_kind, subject_id, scope_kind, scope_id,
             collection, action, can_delegate, may_permit_delegation, granted_by_actor_id, expires_at)
           values ($1, gen_random_uuid(), 'person', $2, 'record', $3, 'task', 'read',
                   false, false, $4, now() + interval '10 seconds')`,
          [world.alpha, ben.personId, world.tasks[0], world.member.actorId],
        );
      });
      const now = Math.floor(Date.now() / 1000);
      const minted = await mintFor(live, ben, [`task:${world.tasks[0]}`]);
      expect(minted).toHaveProperty('token');
      const { claims } = opened(String((minted as { token: string }).token), world.key.publicJwk);
      expect(claims.exp).toBeLessThanOrEqual(now + 11);
    });

    it('a task grant that admitted the task and expired while the mint ran leaves no token', async () => {
      const ivy = await enrol(world.fixture.db.app, world.alpha, 'ivy');
      const grant = await world.fixture.db.app.withBusiness(world.alpha, async (tx) => {
        // A grant that never expires and does not reach the task, so ivy stands without it.
        await grantTo(tx, ivy, 'read', { kind: 'party', id: world.clients[1] });
        return await grantTo(tx, ivy, 'read', { kind: 'record', id: world.tasks[0] });
      });
      await admin(
        `update public.grants set expires_at = now() + interval '2 seconds' where id = $1`,
        [grant],
      );
      const live = liveWith(
        async () => {},
        async () => {
          await sleep(3000);
        },
      );
      const minted = await mintFor(live, ivy, [`task:${world.tasks[0]}`]);
      expect(minted).not.toHaveProperty('token');
    });

    it("a login remapped to another person while a task's check runs is refused the mint", async () => {
      const live = liveWith(
        async () => {},
        async () => {
          const [mapping] = await admin(
            `update public.person_logins set active = false, deactivated_at = now()
              where business_id = $1 and person_id = $2 and active
              returning login_id`,
            [world.alpha, world.rita.personId],
          );
          await admin(
            `insert into public.person_logins
               (business_id, id, login_id, person_id, active, linked_by_actor_id)
             values ($1, gen_random_uuid(), $2, $3, true, $4)`,
            [
              world.alpha,
              (mapping as { login_id: string }).login_id,
              world.pat.personId,
              world.member.actorId,
            ],
          );
        },
      );
      const minted = await mintFor(live, world.rita, [`task:${world.tasks[1]}`]);
      expect(minted).not.toHaveProperty('token');
    });
  },
);
