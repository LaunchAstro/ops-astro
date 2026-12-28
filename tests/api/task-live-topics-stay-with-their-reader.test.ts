// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: task list live topics stay within business, client and person reach
//
// Spec #3649, ticket #3650: the topics the task lists ask for (the board, the
// people and client pickers, and the reader's own updates) are admitted to the
// right reader only. One case per boundary: business, client and person, an
// external client login, and the positive case. Regression guards: they pass
// on main, and keep the task screens' new subscriptions inside these bounds.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { addClient, grantTo, shareWithClient, type Member } from '../commands/fixture.ts';
import { authorised, tokenFor } from './fixture.ts';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import {
  createTokenWorld,
  handlerOf,
  mint,
  channel,
  opened,
  type Minted,
  type TokenWorld,
} from './live-token-world.ts';

const TASK_TOPICS = ['board', 'clients', 'people', 'account'];

let world: TokenWorld;
let portal: Member;
let handle: ReturnType<typeof handlerOf>;
const as = async (who: Member) => authorised(await tokenFor(who.presented.subject));
const listed = (answer: Minted): readonly string[] =>
  opened(String(answer.body['token']), world.key.publicJwk).claims.ops_live.t;

// eslint-disable-next-line max-lines-per-function -- one authority world, exercised through the mint route.
describe.skipIf(databaseUrlFromEnvironment() === undefined)('task live topics', () => {
  beforeAll(async () => {
    world = await createTokenWorld('task_live_topics');
    for (const id of world.clients) {
      // eslint-disable-next-line no-await-in-loop -- install each client anchor through the application role.
      await addClient(world.fixture.db.app, world.alpha, id, world.member);
    }
    await world.fixture.db.app.withBusiness(world.alpha, async (tx) => {
      await grantTo(tx, world.member, 'share', { kind: 'record', id: world.tasks[0] });
    });
    portal = await shareWithClient(world.fixture.db.app, world.alpha, world.member, world.tasks[0]);
    handle = handlerOf(world.settings());
  }, 240_000);
  afterAll(async () => {
    await world?.drop();
  });

  it("business: a reader in another business gets none of this business's task topics", async () => {
    const here = await mint(handle, await as(world.bea), TASK_TOPICS);
    expect(here.body).not.toHaveProperty('token');
    const own = await mint(handle, await as(world.bea), TASK_TOPICS, 'bravo');
    expect(own.status).toBe(200);
    for (const topic of listed(own)) expect(topic.startsWith(`live:${world.bravo}:`)).toBe(true);
  });

  it("client: a reader of one client hears that client's tasks and none of another client's", async () => {
    const answer = await mint(handle, await as(world.pat), TASK_TOPICS);
    expect(answer.status).toBe(200);
    const topics = listed(answer);
    expect(topics).toContain(channel(world.alpha, 'party', world.clients[0]));
    expect(topics).not.toContain(channel(world.alpha, 'board'));
    expect(topics).not.toContain(channel(world.alpha, 'clients'));
    for (const topic of topics) expect(topic).not.toContain(world.clients[1]);
  });

  it("person: a reader's own updates are listed for that reader alone", async () => {
    const pat = listed(await mint(handle, await as(world.pat), ['account']));
    const member = listed(await mint(handle, await as(world.member), ['account']));
    expect(pat).toContain(channel(world.alpha, 'account', world.pat.personId));
    expect(member).toContain(channel(world.alpha, 'account', world.member.personId));
    for (const topic of pat) expect(topic).not.toContain(world.member.personId);
    for (const topic of member) expect(topic).not.toContain(world.pat.personId);
  });

  it('an external client login gets no token for any task topic', async () => {
    const answer = await mint(handle, await as(portal), TASK_TOPICS);
    expect(answer.status).toBe(404);
    expect(answer.body).not.toHaveProperty('token');
  });

  it('positive: an agency reader of the whole business hears the board, every client and its own updates', async () => {
    const answer = await mint(handle, await as(world.member), TASK_TOPICS);
    expect(answer.status).toBe(200);
    const topics = listed(answer);
    expect(topics).toContain(channel(world.alpha, 'board'));
    expect(topics).toContain(channel(world.alpha, 'clients'));
    expect(topics).toContain(channel(world.alpha, 'account', world.member.personId));
  });
});
