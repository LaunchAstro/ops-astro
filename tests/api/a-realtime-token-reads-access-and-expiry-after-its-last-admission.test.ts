// SPDX-License-Identifier: AGPL-3.0-only
//
// #1277 PR 2: a mint asks its admissions in separate transactions. Access and
// the grants' expiry are read after the last of them, so access ended while a
// task's check runs refuses the whole mint, and a short grant issued while it
// runs still caps the token. The task check is the injected `admit`, which
// does the change and then asks the real `admitReads`.
//
// Red before the fix: the board's standing and the expiry were read first, so
// the first case signed a board token after the task check had refused the
// login, and the second signed for 300 seconds past a 10-second grant.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { liveRealtimeSettings } from '../../apps/api/live-realtime-settings.ts';
import { mintLiveToken, type LiveRealtimeOptions } from '../../apps/api/live-realtime.ts';
import { admitReads } from '../../packages/core-commands/src/index.ts';
import { enrol, grantTo, type Member } from '../commands/fixture.ts';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import { createTokenWorld, opened, type TokenWorld } from './live-token-world.ts';

let world: TokenWorld;

/** The live options with `before` run inside the task check, ahead of the real one. */
function liveWith(before: () => Promise<void>): LiveRealtimeOptions {
  const { minting } = liveRealtimeSettings(world.settings());
  if (minting === undefined) throw new Error('the world sets the signing key');
  return {
    minting,
    admit: async (...args) => {
      await before();
      return await admitReads(...args);
    },
  };
}

async function readerOfAll(name: string): Promise<Member> {
  const member = await enrol(world.fixture.db.app, world.alpha, name);
  await world.fixture.db.app.withBusiness(world.alpha, async (tx) => {
    await grantTo(tx, member, 'read');
  });
  return member;
}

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

    it("access ended while a task's check runs refuses the whole mint, board included", async () => {
      const ada = await readerOfAll('ada');
      const live = liveWith(async () => {
        await world.fixture.db.admin.execute(
          `update public.memberships set active = false, ended_at = now()
            where business_id = $1 and person_id = $2`,
          [world.alpha, ada.personId],
        );
        await world.fixture.db.admin.execute(
          `insert into public.access_endings (business_id, person_id, login_id, ended_by_actor_id)
           select business_id, person_id, login_id, $3 from public.person_logins
            where business_id = $1 and person_id = $2`,
          [world.alpha, ada.personId, world.member.actorId],
        );
      });
      const minted = await mintLiveToken(world.fixture.db.app, live, world.alpha, ada.presented, {
        topics: ['board', `task:${world.tasks[0]}`],
      });
      expect(minted).not.toHaveProperty('token');
    });

    it("a 10-second grant issued while a task's check runs caps the token at its expiry", async () => {
      const ben = await readerOfAll('ben');
      const live = liveWith(async () => {
        const grant = await world.fixture.db.app.withBusiness(
          world.alpha,
          async (tx) => await grantTo(tx, ben, 'read', { kind: 'record', id: world.tasks[0] }),
        );
        await world.fixture.db.admin.execute(
          `update public.grants set expires_at = now() + interval '10 seconds' where id = $1`,
          [grant],
        );
      });
      const now = Math.floor(Date.now() / 1000);
      const minted = await mintLiveToken(world.fixture.db.app, live, world.alpha, ben.presented, {
        topics: [`task:${world.tasks[0]}`],
      });
      expect(minted).toHaveProperty('token');
      const { claims } = opened(String((minted as { token: string }).token), world.key.publicJwk);
      expect(claims.exp).toBeLessThanOrEqual(now + 11);
    });
  },
);
