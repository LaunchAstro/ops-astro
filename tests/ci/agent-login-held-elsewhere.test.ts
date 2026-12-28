// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite conformance isolation: #1999 D3 proof 22: the agent-login make and restore refuse an address another business holds before any provider user, login or mapping and print no address, a rerun completes once the hold ends; a grant that runs out during the hold's ending-key wait stops the act before it writes
//
// #1999 D3 in the agent login tool (scripts/ops/agent-login.ts): before it
// makes a provider user, the provider phase asks whether another business
// holds the act's address, under the address's lock, and refuses with the
// rule's name, making no provider user, login or mapping and printing no
// address; the reserved act stays as the journal, and a rerun once the hold
// has ended completes it. A restore is refused the same way. And the operator
// is judged after the hold's last wait: a grant that runs out while the hold
// waits on the operator's session-ending keys stops the act before it writes.

import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { connectAsAdmin } from '../../packages/core-records/src/tenancy/database.ts';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import { insertActor, insertPerson } from '../identity/fixture.ts';
import { holdIn, release } from '../access/held-elsewhere-world.ts';
import {
  actsOf,
  agentOf,
  makeArgs,
  makeWorld,
  mappingsOf,
  runAct,
  waitingOnTheLock,
  type World,
} from './agent-login.fixture.ts';
import { made } from './agent-login-acts.fixture.ts';
import { providerUsers } from './agent-login-provider.fixture.ts';

const serverUrl = databaseUrlFromEnvironment();
await import(new URL('../support/pooler-at-loopback.mjs', import.meta.url).href);
Reflect.set(globalThis, Symbol.for('ops-astro.test.plaintext-at-loopback'), true);

let world: World;
let betaActor: string;
const users = providerUsers();
const posts = (from: number): string[] =>
  world.provider.calls.slice(from).filter((call) => call === 'POST /admin/users');

const heldInBeta = async (address: string) =>
  await holdIn(world.db.app, world.beta, address, 'teammate', betaActor);

async function refusesAnAddressHeldElsewhere(): Promise<void> {
  const agent = await agentOf(world);
  const local = `helper-${randomUUID().slice(0, 8)}`;
  const hold = await heldInBeta(`${local}+g1@example.test`);
  const calls = world.provider.calls.length;
  const args = makeArgs(agent, `${local}@example.test`);
  const refused = await runAct(world, { args });
  expect(refused.status).toBe(1);
  expect(refused.printed).toContain('LOGIN_HELD_ELSEWHERE');
  expect(refused.printed).not.toContain(local);
  expect(posts(calls)).toStrictEqual([]);
  expect(users.list.some((user) => user.email.startsWith(local))).toBe(false);
  expect(await mappingsOf(world, agent)).toHaveLength(0);
  const [act, ...more] = await actsOf(world, agent);
  expect(more).toStrictEqual([]);
  expect(act).toMatchObject({ phase: 'reserved', provider_subject: null, login_id: null });
  // A rerun while the hold stands refuses again; once it ends, the act completes.
  expect((await runAct(world, { args })).status).toBe(1);
  await release(world.db.app, hold);
  const done = await runAct(world, { args });
  expect(done.printed).toContain('made');
  expect(done.status).toBe(0);
  expect(await mappingsOf(world, agent)).toHaveLength(1);
}

async function restoreRefusesAnAddressHeldElsewhere(): Promise<void> {
  const { agent, email } = await made(world);
  expect((await runAct(world, { args: ['stop', '--agent', agent] })).status).toBe(0);
  const hold = await heldInBeta(email.replace('@', '+g2@'));
  const calls = world.provider.calls.length;
  const args = ['restore', ...makeArgs(agent, email).slice(1)];
  const refused = await runAct(world, { args });
  expect(refused.status).toBe(1);
  expect(refused.printed).toContain('LOGIN_HELD_ELSEWHERE');
  expect(refused.printed).not.toContain(email.split('@')[0]);
  expect(posts(calls)).toStrictEqual([]);
  expect(await mappingsOf(world, agent)).toHaveLength(0);
  await release(world.db.app, hold);
  expect((await runAct(world, { args })).status).toBe(0);
  expect(await mappingsOf(world, agent)).toHaveLength(1);
}

async function grantLapsesDuringTheEndingKeyWait(): Promise<void> {
  const agent = await agentOf(world);
  const calls = world.provider.calls.length;
  await world.db.admin.execute(
    `update public.grants set expires_at = clock_timestamp() + interval '1500 milliseconds'
      where business_id = $1 and subject_id = $2 and collection = 'operations'`,
    [world.alpha, world.operatorPerson],
  );
  const plain = (world.env['DATABASE_ADMIN_URL'] ?? '').replace(
    /sslmode=require/u,
    'sslmode=disable',
  );
  const holder = connectAsAdmin(plain, { source: 'harness' });
  try {
    const { running } = await holder.transaction(async (execute) => {
      // The operator's session's ending key, held as an ending in progress holds it.
      await execute('select pg_advisory_xact_lock(hashtextextended($1, 0))', [
        `session-ending:session:${world.operatorSession.toLowerCase()}`,
      ]);
      const started = runAct(world, { args: makeArgs(agent) });
      await Promise.race([waitingOnTheLock(world), started]);
      await sleep(2500);
      return { running: started };
    });
    const result = await running;
    expect(result.status).toBe(1);
    expect(result.printed).toContain('no longer the operator');
    expect(await actsOf(world, agent)).toHaveLength(0);
    expect(posts(calls)).toStrictEqual([]);
    expect(await mappingsOf(world, agent)).toHaveLength(0);
  } finally {
    await holder.close();
    await world.db.admin.execute(
      `update public.grants set expires_at = null
        where business_id = $1 and subject_id = $2 and collection = 'operations'`,
      [world.alpha, world.operatorPerson],
    );
  }
}

describe.skipIf(serverUrl === undefined)('agent login: one email, one login', () => {
  beforeAll(async () => {
    world = await makeWorld(serverUrl ?? '', users.handle);
    users.world = world;
    betaActor = await world.db.app.withBusiness(world.beta, async (tx) => {
      const person = await insertPerson(tx, 'Bo Beta');
      return await insertActor(tx, person);
    });
  }, 60_000);
  afterAll(async () => await world?.close());

  it(
    'the agent-login script refuses an address held by another business and inserts nothing; a rerun after the hold ends completes',
    refusesAnAddressHeldElsewhere,
    60_000,
  );
  it(
    'the agent-login restore refuses an address held by another business and inserts nothing; a rerun after the hold ends completes',
    restoreRefusesAnAddressHeldElsewhere,
    60_000,
  );
  it(
    "the agent-login script whose operator's grant lapses while its hold waits on the operator's session-ending keys makes no provider user and no login",
    grantLapsesDuringTheEndingKeyWait,
    60_000,
  );
});
