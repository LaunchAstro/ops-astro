// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: a revoked grant or chat read drops its topic; a deactivated identity, ended session or ended access is refused; grant expiry caps the token; over 64 topics is refused
//
// #1277 PR 2: the next mint lists only what access allows now. A revoked
// grant, a revoked chat read, a deactivated acting identity, an ended session
// and an ended access each drop the topic or refuse the call; a token never
// outlives the grant that admitted it; a list over 64 channel topics is
// refused. Feature reds: on main the route does not exist (404).

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { enrol, grantTo, type Member } from '../commands/fixture.ts';
import { signBearer } from '../support/sign-in.ts';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import { authorised, ISSUER, tokenFor } from './fixture.ts';
import {
  channel,
  createTokenWorld,
  handlerOf,
  mint,
  opened,
  type TokenWorld,
} from './live-token-world.ts';

let world: TokenWorld;
let handle: (request: Request) => Promise<Response>;

const as = async (member: Member) => authorised(await tokenFor(member.presented.subject));
const topicsOf = (body: Record<string, unknown>): readonly string[] =>
  body['token'] === undefined
    ? []
    : opened(String(body['token']), world.key.publicJwk).claims.ops_live.t;
const admin = async (sql: string, params: readonly unknown[]) =>
  await world.fixture.db.admin.execute(sql, params);

async function newMember(name: string): Promise<Member> {
  return await enrol(world.fixture.db.app, world.alpha, name);
}

// eslint-disable-next-line max-lines-per-function -- one suite over one world
describe.skipIf(databaseUrlFromEnvironment() === undefined)(
  'a Realtime token follows access as it is now',
  { timeout: 120_000 },
  // eslint-disable-next-line max-lines-per-function -- one suite over one world
  () => {
    beforeAll(async () => {
      world = await createTokenWorld('live_token_drop');
      handle = handlerOf(world.settings());
    }, 240_000);

    afterAll(async () => {
      await world?.drop();
    });

    it("a revoked client grant drops that client's topic from the next mint", async () => {
      const before = await mint(handle, await as(world.pat), ['board']);
      expect(topicsOf(before.body)).toContain(channel(world.alpha, 'party', world.clients[0]));
      await admin('update public.grants set revoked_at = now() where id = $1', [world.patParty]);
      const after = await mint(handle, await as(world.pat), ['board']);
      expect(topicsOf(after.body)).not.toContain(channel(world.alpha, 'party', world.clients[0]));
    });

    it("the board lists the person's conversations, and a revoked chat read drops one from both lists", async () => {
      const page = `conversation:${world.conversation}`;
      const topic = channel(world.alpha, 'conversation', world.conversation);
      const board = await mint(handle, await as(world.member), ['board']);
      expect(topicsOf(board.body)).toContain(topic);
      const before = await mint(handle, await as(world.member), ['board', page]);
      expect(topicsOf(before.body)).toContain(topic);
      await admin('update public.grants set revoked_at = now() where id = $1', [world.memberChat]);
      const after = await mint(handle, await as(world.member), ['board', page]);
      expect(after.status).toBe(200);
      expect(topicsOf(after.body)).toContain(channel(world.alpha, 'board'));
      expect(topicsOf(after.body)).not.toContain(topic);
      expect(after.body['refused']).toStrictEqual([page]);
      const boardAfter = await mint(handle, await as(world.member), ['board']);
      expect(topicsOf(boardAfter.body)).not.toContain(topic);
    });

    it('a deactivated acting identity is refused the mint', async () => {
      const dan = await newMember('dan');
      await world.fixture.db.app.withBusiness(world.alpha, async (tx) => {
        await grantTo(tx, dan, 'read');
      });
      expect((await mint(handle, await as(dan), ['board'])).status).toBe(200);
      await admin('update public.actors set active = false, deactivated_at = now() where id = $1', [
        dan.actorId,
      ]);
      expect((await mint(handle, await as(dan), ['board'])).body).not.toHaveProperty('token');
    });

    it('an ended session is refused the mint', async () => {
      const sam = await newMember('sam');
      await world.fixture.db.app.withBusiness(world.alpha, async (tx) => {
        await grantTo(tx, sam, 'read');
      });
      const session = randomUUID();
      const now = Math.floor(Date.now() / 1000);
      const bearer = authorised(
        await signBearer({
          sub: sam.presented.subject,
          aud: 'authenticated',
          iss: ISSUER,
          role: 'authenticated',
          session_id: session,
          exp: now + 600,
          amr: [{ method: 'password', timestamp: now }],
        }),
      );
      expect((await mint(handle, bearer, ['board'])).status).toBe(200);
      await admin('insert into ops.ended_provider_sessions (session_id) values ($1)', [session]);
      expect((await mint(handle, bearer, ['board'])).body).not.toHaveProperty('token');
    });

    it('an ended access is refused the mint', async () => {
      const ann = await newMember('ann');
      await world.fixture.db.app.withBusiness(world.alpha, async (tx) => {
        await grantTo(tx, ann, 'read');
      });
      expect((await mint(handle, await as(ann), ['board'])).status).toBe(200);
      // As `access.end` writes it: the membership closed, then the ending row.
      await admin(
        `update public.memberships set active = false, ended_at = now()
          where business_id = $1 and person_id = $2`,
        [world.alpha, ann.personId],
      );
      await admin(
        `insert into public.access_endings (business_id, person_id, login_id, ended_by_actor_id)
         select business_id, person_id, login_id, $3 from public.person_logins
          where business_id = $1 and person_id = $2`,
        [world.alpha, ann.personId, world.member.actorId],
      );
      expect((await mint(handle, await as(ann), ['board'])).body).not.toHaveProperty('token');
    });

    it('a grant expiring in 60 seconds caps the token at that time', async () => {
      const eve = await newMember('eve');
      const grant = await world.fixture.db.app.withBusiness(
        world.alpha,
        async (tx) => await grantTo(tx, eve, 'read', { kind: 'party', id: world.clients[1] }),
      );
      await admin(
        `update public.grants set expires_at = now() + interval '60 seconds' where id = $1`,
        [grant],
      );
      const now = Math.floor(Date.now() / 1000);
      const answer = await mint(handle, await as(eve), ['board']);
      const { claims } = opened(String(answer.body['token']), world.key.publicJwk);
      expect(claims.exp).toBeLessThanOrEqual(now + 61);
      expect(claims.exp).toBeGreaterThanOrEqual(now + 55);
    });

    it('a list over 64 channel topics is refused, and no token is signed', async () => {
      const rex = await newMember('rex');
      for (let at = 0; at < 70; at += 1) {
        // oxlint-disable-next-line no-await-in-loop -- one grant at a time
        await admin(
          `insert into public.grants (business_id, id, subject_kind, subject_id, scope_kind, scope_id,
             collection, action, can_delegate, may_permit_delegation, granted_by_actor_id)
           values ($1, gen_random_uuid(), 'person', $2, 'record', gen_random_uuid(), 'task', 'read',
                   false, false, $3)`,
          [world.alpha, rex.personId, world.member.actorId],
        );
      }
      const answer = await mint(handle, await as(rex), ['board']);
      expect(answer.status).not.toBe(200);
      expect(answer.body).not.toHaveProperty('token');
    });
  },
);
