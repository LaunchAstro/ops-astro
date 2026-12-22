// SPDX-License-Identifier: AGPL-3.0-only
//
// Spec #3649, tickets #3656 and #3658 (owner decision Q77): the live updates
// of who is timing what are minted to an owner or admin of the business alone.
// A staff member, an owner of another business, an external client and a
// signed-out caller are refused them. Refusal cases are red until #3660.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { grantTo, shareWithClient, type Member } from '../commands/fixture.ts';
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

let world: TokenWorld;
let admin: Member;
let portal: Member;
let handle: ReturnType<typeof handlerOf>;
const as = async (who: Member) => authorised(await tokenFor(who.presented.subject));
const listed = (answer: Minted): readonly string[] =>
  opened(String(answer.body['token']), world.key.publicJwk).claims.ops_live.t;

async function makeRole(business: string, member: Member, role: 'owner' | 'admin') {
  await world.fixture.db.admin.execute(
    'update public.memberships set role_key = $3 where business_id = $1 and person_id = $2',
    [business, member.personId, role],
  );
}

// eslint-disable-next-line max-lines-per-function -- one authority world, exercised through the mint route.
describe.skipIf(databaseUrlFromEnvironment() === undefined)('the timing list topic', () => {
  beforeAll(async () => {
    world = await createTokenWorld('timing_list');
    admin = world.rita;
    await world.fixture.db.app.withBusiness(world.alpha, async (tx) => {
      await grantTo(tx, admin, 'read');
      await grantTo(tx, world.pat, 'read');
      await grantTo(tx, world.member, 'share', { kind: 'record', id: world.tasks[0] });
    });
    portal = await shareWithClient(world.fixture.db.app, world.alpha, world.member, world.tasks[0]);
    await makeRole(world.alpha, admin, 'admin');
    await makeRole(world.bravo, world.bea, 'owner');
    handle = handlerOf(world.settings());
  }, 240_000);
  afterAll(async () => {
    await world?.drop();
  });

  it('positive: an admin of the business is admitted to its timing list', async () => {
    const answer = await mint(handle, await as(admin), ['timing']);
    expect(answer.status).toBe(200);
    expect(listed(answer)).toContain(channel(world.alpha, 'timing'));
  });

  it('a staff member is refused the timing list', async () => {
    const answer = await mint(handle, await as(world.pat), ['timing', 'board']);
    expect(answer.body['refused']).toEqual(['timing']);
    expect(listed(answer)).not.toContain(channel(world.alpha, 'timing'));
  });

  it("an owner of another business gets nothing of this business's timing list", async () => {
    const here = await mint(handle, await as(world.bea), ['timing']);
    expect(here.body).not.toHaveProperty('token');
    const own = await mint(handle, await as(world.bea), ['timing'], 'bravo');
    expect(listed(own)).toEqual(expect.arrayContaining([channel(world.bravo, 'timing')]));
    for (const topic of listed(own)) expect(topic).not.toContain(world.alpha);
  });

  it('a signed-out caller gets no token for it', async () => {
    const answer = await mint(handle, {}, ['timing']);
    expect(answer.status).toBeGreaterThanOrEqual(400);
    expect(answer.body).not.toHaveProperty('token');
  });

  it('an external client is refused any token for it', async () => {
    const answer = await mint(handle, await as(portal), ['timing']);
    expect(answer.status).toBe(404);
    expect(answer.body).not.toHaveProperty('token');
  });
});
