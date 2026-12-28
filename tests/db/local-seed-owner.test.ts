// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite conformance: The documented local seed creates one repeatable made-up owner who can read the owner-only model offer, while the administrator, no-grant member and orphan login retain their refusals

import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { executeRead } from '../../packages/core-commands/src/reads/execute.ts';
import { CHATGPT_PLAN_PROVIDER } from '../../packages/core-connectors/src/index.ts';
import type { BusinessId } from '../../packages/core-records/src/tenancy/database.ts';
import type { VerifiedSubject } from '../../packages/core-records/src/identity/verified-subject.ts';
import { serverUrl } from './click-through-seed.fixture.ts';
import {
  closeWorld,
  expectSuccessfulSteps,
  openWorld,
  startAsDocumented,
  type World,
} from '../ci/local-seed-documented-order.fixture.ts';

interface Login {
  readonly email: string;
  readonly business: string;
  readonly role: string;
  readonly subject: string;
  readonly grants?: readonly (readonly string[])[];
}

const logins: string = resolve(import.meta.dirname, '../../scripts/local/synthetic-logins.mjs');
const planIds = ['gpt-6.1-luna', 'gpt-6.1-sol'];

it('the synthetic cast includes one alpha owner with only the conversation grant', async () => {
  const { PEOPLE } = (await import(logins)) as { PEOPLE: readonly Login[] };
  expect(PEOPLE.filter((login) => login.role === 'owner')).toEqual([
    expect.objectContaining({ business: 'A', grants: [['conversation', 'write']] }),
  ]);
});

let world: World;
let business: BusinessId;
let users: readonly Login[];
let before: readonly unknown[];

const identities = async () =>
  await world.db!.admin.execute(
    `select l.id as login, pl.id as mapping, pl.person_id, m.id as membership, m.role_key
       from public.logins l
       left join public.person_logins pl on pl.business_id = l.business_id and pl.login_id = l.id
       left join public.memberships m on m.business_id = pl.business_id and m.person_id = pl.person_id
      order by l.id, pl.id, m.id`,
  );

const presented = (email: string): VerifiedSubject => {
  const user = users.find((login) => login.email === email);
  expect(user).toBeDefined();
  return { provider: 'supabase', subject: user!.subject };
};

describe.skipIf(serverUrl === undefined)('the seeded owner on the documented local stack', () => {
  beforeAll(async () => {
    world = await openWorld();
    const first = await startAsDocumented(world);
    expectSuccessfulSteps(first);
    before = await identities();
    const second = await startAsDocumented(world);
    expectSuccessfulSteps(second);
    users = JSON.parse(readFileSync(join(world.root, '.local/synthetic-users.json'), 'utf8'));
    const [alpha] = await world.db!.admin.execute<{ id: BusinessId }>(
      "select id from public.businesses where key = 'alpha'",
    );
    business = alpha!.id;
    vi.stubEnv('OPS_AGENT_PROVIDER', 'ollama');
    vi.stubEnv('MODEL_BROKER_CARRIER', JSON.stringify({ agent: crypto.randomUUID(), people: [] }));
    vi.stubEnv('MODEL_BROKER_ROUTES', JSON.stringify([{ provider: CHATGPT_PLAN_PROVIDER }]));
  }, 600_000);

  afterAll(async () => {
    vi.unstubAllEnvs();
    if (world !== undefined) await closeWorld(world);
  });

  it('keeps the same logins, mappings and memberships after the second seed', async () => {
    expect(await identities()).toEqual(before);
    const owners = await world.db!.admin.execute(
      "select id from public.memberships where business_id = $1 and role_key = 'owner' and active",
      [business],
    );
    expect(owners).toHaveLength(1);
  });

  it('offers both plan models to the seeded owner without a model call or membership edit', async () => {
    const owner = users.find((login) => login.business === 'A' && login.role === 'owner');
    expect(owner).toBeDefined();
    const offered = await executeRead(world.db!.app, business, presented(owner!.email), {
      read: 'conversation.models',
    });
    expect(offered).toMatchObject({
      models: expect.arrayContaining(planIds.map((id) => expect.objectContaining({ id }))),
    });
    expect(await world.db!.admin.execute('select id from public.model_calls')).toEqual([]);
  });

  nonOwnerRefusals();
});

function nonOwnerRefusals() {
  it('keeps the administrator ineligible for the owner-only plan models', async () => {
    const offered = await executeRead(world.db!.app, business, presented('ada@alpha.local'), {
      read: 'conversation.models',
    });
    expect(offered).toMatchObject({
      unavailable: expect.arrayContaining(
        planIds.map((id) =>
          expect.objectContaining({ id, code: 'SUBSCRIPTION_NOT_OWNER_STARTED' }),
        ),
      ),
    });
    for (const id of planIds) {
      expect(offered).not.toMatchObject({
        models: expect.arrayContaining([expect.objectContaining({ id })]),
      });
    }
  });

  it('preserves the member with no grant and the login with no membership', async () => {
    const noGrant = await executeRead(world.db!.app, business, presented('noah@alpha.local'), {
      read: 'conversation.models',
    });
    expect(noGrant).toMatchObject({ code: 'SCOPE_NOT_GRANTED' });
    const orphan = await executeRead(world.db!.app, business, presented('orphan@alpha.local'), {
      read: 'conversation.models',
    });
    expect(orphan).toMatchObject({ code: 'AUTH_NO_MEMBERSHIP' });
  });
}
