// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: read-domain mint admissions preserve business and client reach and non-task grant expiry
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { addClient, enrol, grantTo, shareWithClient, type Member } from '../commands/fixture.ts';
import { authorised, tokenFor } from './fixture.ts';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import {
  createTokenWorld,
  handlerOf,
  mint,
  channel,
  opened,
  type TokenWorld,
} from './live-token-world.ts';

let world: TokenWorld;
let portal: Member;
let handle: ReturnType<typeof handlerOf>;
const as = async (who: Member) => authorised(await tokenFor(who.presented.subject));
const listed = (body: Record<string, unknown>) =>
  opened(String(body['token']), world.key.publicJwk).claims.ops_live.t;

// eslint-disable-next-line max-lines-per-function -- one authority world, exercised through the mint route.
describe.skipIf(databaseUrlFromEnvironment() === undefined)('live read domain admission', () => {
  beforeAll(async () => {
    world = await createTokenWorld('live_read_domains');
    for (const id of world.clients) {
      // eslint-disable-next-line no-await-in-loop -- install each client anchor through the application role.
      await addClient(world.fixture.db.app, world.alpha, id, world.member);
    }
    // Sharing needs `share` on the task; the token world's member holds no such grant.
    await world.fixture.db.app.withBusiness(world.alpha, async (tx) => {
      await grantTo(tx, world.member, 'share', { kind: 'record', id: world.tasks[0] });
    });
    portal = await shareWithClient(world.fixture.db.app, world.alpha, world.member, world.tasks[0]);
    await world.fixture.db.app.withBusiness(world.alpha, async (tx) => {
      await grantTo(
        tx,
        portal,
        'read',
        { kind: 'party', id: world.clients[0] },
        false,
        'questionnaire',
      );
      await grantTo(tx, world.member, 'read', undefined, false, 'docs');
      await grantTo(
        tx,
        world.pat,
        'read',
        { kind: 'party', id: world.clients[0] },
        false,
        'finance',
      );
      await grantTo(
        tx,
        world.pat,
        'read',
        { kind: 'party', id: world.clients[0] },
        false,
        'connection',
      );
      await grantTo(
        tx,
        world.pat,
        'manage',
        { kind: 'party', id: world.clients[0] },
        false,
        'custody',
      );
    });
    handle = handlerOf(world.settings());
  }, 240_000);
  afterAll(async () => {
    await world?.drop();
  });

  it('a scoped client list hears only its admitted clients and a business reader hears new clients', async () => {
    const scoped = await mint(handle, await as(world.pat), [
      'clients',
      `client:${world.clients[1]}`,
    ]);
    expect(scoped.status).toBe(200);
    expect(listed(scoped.body)).toEqual([
      channel(world.alpha, 'client', world.clients[0]),
      channel(world.alpha, 'person', world.pat.personId),
    ]);
    expect(scoped.body['refused']).toEqual([`client:${world.clients[1]}`]);
    const book = await mint(handle, await as(world.member), ['clients']);
    expect(listed(book.body)).toEqual([
      channel(world.alpha, 'clients'),
      channel(world.alpha, 'person', world.member.personId),
    ]);
  });

  it('client-scoped finance and connection reads hear only their admitted client activity', async () => {
    const answer = await mint(handle, await as(world.pat), ['finance', 'connections', 'secrets']);
    expect(answer.status).toBe(200);
    expect(listed(answer.body).toSorted()).toEqual(
      [
        channel(world.alpha, 'finance', world.clients[0]),
        channel(world.alpha, 'connections', world.clients[0]),
        channel(world.alpha, 'secrets', world.clients[0]),
        channel(world.alpha, 'person', world.pat.personId),
      ].toSorted(),
    );
  });

  // Off until #3183's receiver role is on main (#3265): every live token is an
  // `authenticated` session to the project key set, so no outside party gets one.
  it('a client login gets no live token, not even for its own questionnaire', async () => {
    const own = `questionnaire:${world.clients[0]}`;
    const answer = await mint(handle, await as(portal), [own, 'board']);
    expect(answer.status).toBe(404);
    expect(answer.body).not.toHaveProperty('token');
  });

  it('task authority does not admit Docs, questionnaires, administrative access or another business', async () => {
    const topics = ['docs', `questionnaire:${world.clients[0]}`, 'access'];
    const taskOnly = await mint(handle, await as(world.rita), topics);
    expect(taskOnly.body).not.toHaveProperty('token');
    const foreign = await mint(handle, await as(world.bea), ['clients', 'docs']);
    expect(foreign.body).not.toHaveProperty('token');
    const own = await mint(handle, await as(world.member), ['docs']);
    expect(listed(own.body)).toContain(channel(world.alpha, 'docs'));
  });

  it('a non-task expiring grant caps its token and revocation withdraws its topic', async () => {
    const reader = await enrol(world.fixture.db.app, world.alpha, `reader-${randomUUID()}`);
    let grant = '';
    await world.fixture.db.app.withBusiness(world.alpha, async (tx) => {
      grant = await grantTo(tx, reader, 'read', undefined, false, 'docs');
      await tx.query(
        "update public.grants set expires_at = clock_timestamp() + interval '55 seconds' where business_id = $1 and id = $2",
        [world.alpha, grant],
      );
    });
    const answer = await mint(handle, await as(reader), ['docs']);
    expect(answer.status).toBe(200);
    const claims = opened(String(answer.body['token']), world.key.publicJwk).claims;
    expect(claims.exp - claims.iat).toBeLessThanOrEqual(55);
    await world.fixture.db.app.withBusiness(world.alpha, async (tx) => {
      await tx.query(
        'update public.grants set revoked_at = clock_timestamp() where business_id = $1 and id = $2',
        [world.alpha, grant],
      );
    });
    expect((await mint(handle, await as(reader), ['docs'])).body).not.toHaveProperty('token');
  });
});
