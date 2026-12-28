// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: the live token route lists only the channel topics the board, task and conversation checks admit, for the caller's own business, signed with the live key for at most 300 s
//
// #1277 PR 2: `POST /api/b/<business>/live/realtime` mints a short ES256 token
// for Supabase Realtime that lists only the channel topics today's admission
// checks allow the signed-in person: their own business, the clients, tasks
// and conversations they may read, their own person topic and the settings.
//
// Feature reds: on main the route does not exist (404), so each case fails at
// its first assertion; after PR 2 each fails at its own check if that check is
// removed (the mutation proofs in the PR).

import { randomUUID, type JsonWebKey as Jwk } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { enrol } from '../commands/fixture.ts';
import { signBearer } from '../support/sign-in.ts';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import { authorised, ISSUER, tokenFor } from './fixture.ts';
import {
  channel,
  createTokenWorld,
  handlerOf,
  LIVE_KEY_ID,
  mint,
  opened,
  PUBLISHABLE_KEY,
  REALTIME_URL,
  type TokenWorld,
} from './live-token-world.ts';

let world: TokenWorld;
let handle: (request: Request) => Promise<Response>;

const as = async (member: { presented: { subject: string } }) =>
  authorised(await tokenFor(member.presented.subject));

const listed = (body: Record<string, unknown>, publicJwk: Jwk): readonly string[] =>
  opened(String(body['token']), publicJwk).claims.ops_live.t;

// eslint-disable-next-line max-lines-per-function -- one suite over one world
describe.skipIf(databaseUrlFromEnvironment() === undefined)(
  'a hosted page is minted a Realtime token for what it may read',
  { timeout: 120_000 },
  // eslint-disable-next-line max-lines-per-function -- one suite over one world
  () => {
    beforeAll(async () => {
      world = await createTokenWorld('live_token_mint');
      handle = handlerOf(world.settings());
    }, 240_000);

    afterAll(async () => {
      await world?.drop();
    });

    it("a member's board token: signed with the live key, five minutes, this API's claims, A's topics only", async () => {
      const before = Math.floor(Date.now() / 1000);
      const answer = await mint(handle, await as(world.member), ['board']);
      expect(answer.status).toBe(200);
      expect(answer.cacheControl).toContain('no-store');
      const { header, claims, signed } = opened(String(answer.body['token']), world.key.publicJwk);
      expect(signed).toBe(true);
      expect(header).toMatchObject({ alg: 'ES256', kid: LIVE_KEY_ID });
      expect(claims).toMatchObject({
        iss: 'ops-astro-live',
        aud: 'ops-live',
        role: 'ops_astro_live_receiver',
        sub: world.member.personId,
      });
      for (const absent of ['session_id', 'email', 'amr', 'aal'])
        expect(claims).not.toHaveProperty(absent);
      expect(claims.exp - claims.iat).toBeLessThanOrEqual(300);
      expect(claims.exp).toBeGreaterThan(before);
      expect(answer.body['exp']).toBe(claims.exp);
      expect(claims.ops_live.b).toBe(world.alpha);
      expect([...claims.ops_live.t].toSorted()).toStrictEqual(
        [
          channel(world.alpha, 'board'),
          channel(world.alpha, 'conversation', world.conversation),
          channel(world.alpha, 'person', world.member.personId),
          channel(world.alpha, 'settings'),
        ].toSorted(),
      );
      expect(answer.body['topics']).toStrictEqual({ board: claims.ops_live.t });
      expect(answer.body['refused']).toStrictEqual([]);
      expect(answer.body['url']).toBe(REALTIME_URL);
      expect(answer.body['apiKey']).toBe(PUBLISHABLE_KEY);
    });

    it("two businesses: B's member gets no token at A's key, and only B topics at B's own", async () => {
      const atA = await mint(handle, await as(world.bea), ['board']);
      expect(atA.status).not.toBe(200);
      expect(atA.body).not.toHaveProperty('token');
      const atB = await mint(handle, await as(world.bea), ['board'], 'bravo');
      expect(atB.status).toBe(200);
      const topics = listed(atB.body, world.key.publicJwk);
      expect(topics.length).toBeGreaterThan(0);
      for (const topic of topics) {
        expect(topic.startsWith(`live:${world.bravo}:`)).toBe(true);
        expect(topic).not.toContain(world.alpha);
      }
    });

    it("a client's reader asking for the board gets that client's topic, never the board or another client", async () => {
      const answer = await mint(handle, await as(world.pat), ['board']);
      expect(answer.status).toBe(200);
      const topics = listed(answer.body, world.key.publicJwk);
      expect(topics).toContain(channel(world.alpha, 'party', world.clients[0]));
      expect(topics).not.toContain(channel(world.alpha, 'board'));
      expect(topics).not.toContain(channel(world.alpha, 'party', world.clients[1]));
      expect(topics.filter((topic) => topic.includes(':task:'))).toStrictEqual([]);
    });

    it("a task topic is admitted by the task's own check, and a refused one is named and listed nowhere", async () => {
      const [other, granted] = world.tasks;
      const answer = await mint(handle, await as(world.rita), [`task:${granted}`, `task:${other}`]);
      expect(answer.status).toBe(200);
      const topics = listed(answer.body, world.key.publicJwk);
      expect(topics).toContain(channel(world.alpha, 'task', granted));
      expect(topics).not.toContain(channel(world.alpha, 'task', other));
      expect(answer.body['refused']).toStrictEqual([`task:${other}`]);
    });

    it('a person granted one task hears that task on the board, nothing else of the business', async () => {
      const answer = await mint(handle, await as(world.rita), ['board']);
      const topics = listed(answer.body, world.key.publicJwk);
      expect(topics).toContain(channel(world.alpha, 'task', world.tasks[1]));
      expect(topics).not.toContain(channel(world.alpha, 'board'));
      expect(topics.filter((topic) => topic.includes(':party:'))).toStrictEqual([]);
    });

    it('a conversation topic is admitted to its members who may chat, and refused to anyone else', async () => {
      const page = `conversation:${world.conversation}`;
      const member = await mint(handle, await as(world.member), [page]);
      expect(listed(member.body, world.key.publicJwk)).toContain(
        channel(world.alpha, 'conversation', world.conversation),
      );
      const rita = await mint(handle, await as(world.rita), [page]);
      expect(rita.body).not.toHaveProperty('token');
    });

    it('an unknown or malformed topic list is refused whole, with no token', async () => {
      for (const topics of [[], ['board', 'board'], ['task:not-a-uuid'], ['everything']]) {
        // oxlint-disable-next-line no-await-in-loop -- one request at a time
        const answer = await mint(handle, await as(world.member), topics);
        expect(answer.body, JSON.stringify(topics)).not.toHaveProperty('token');
      }
    });

    it('a person of the business holding no grant is refused, as the board stream refuses them', async () => {
      const nell = await enrol(world.fixture.db.app, world.alpha, 'nell');
      const answer = await mint(handle, await as(nell), ['board']);
      expect(answer.status).not.toBe(200);
      expect(answer.body).not.toHaveProperty('token');
    });

    it('a sign-in that is not a person of the business gets nothing', async () => {
      const stranger = authorised(
        await signBearer({
          sub: `nobody-${randomUUID()}`,
          aud: 'authenticated',
          iss: ISSUER,
          role: 'authenticated',
          exp: Math.floor(Date.now() / 1000) + 300,
        }),
      );
      const answer = await mint(handle, stranger, ['board']);
      expect(answer.body).not.toHaveProperty('token');
      const none = await mint(handle, {}, ['board']);
      expect(none.body).not.toHaveProperty('token');
    });
  },
);
